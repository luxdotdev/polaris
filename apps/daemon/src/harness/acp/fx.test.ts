import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type PermissionMode, SessionId, TurnId, TurnItem } from "@polaris/protocol";
import { Effect, Option, Schema } from "effect";
import { HarnessEvent } from "../HarnessDriver.ts";
import { makeAcpDriver } from "./AcpDriver.ts";
import { FX } from "./harnesses.ts";
import { choices, toModels } from "./models.ts";
import { allowOnce, autoAllowed } from "./permissions.ts";
import * as P from "./protocol.ts";
import { newTranslator } from "./translate.ts";

const Frame = Schema.fromJsonString(
  Schema.Struct({
    from: Schema.Literals(["client", "agent"]),
    message: Schema.Struct({
      id: Schema.optional(P.RpcId),
      method: Schema.optional(Schema.String),
      params: Schema.optional(Schema.Unknown),
      result: Schema.optional(Schema.Unknown),
    }),
  })
);

const decodeFrame = Schema.decodeUnknownSync(Frame);

const recorded = (mode: "ask" | "auto") =>
  readFileSync(join(import.meta.dir, `testing/fixtures/fx-${mode}-turn.jsonl`), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => decodeFrame(line));

const ask = recorded("ask");

const auto = recorded("auto");

const requests = (frames: ReturnType<typeof recorded>, method: string) =>
  frames.filter((frame) => frame.from === "agent" && frame.message.method === method);

test.each([
  ["supervised", null, ["--permission-mode", "ask"]],
  ["auto", "gpt-6.2-sol", ["--permission-mode", "auto", "--model", "gpt-6.2-sol"]],
  ["full-access", null, ["--permission-mode", "full-access"]],
] satisfies ReadonlyArray<[PermissionMode, string | null, ReadonlyArray<string>]>)(
  "fx starts %s with the matching permission mode",
  (permissionMode, model, argv) => {
    expect(FX.sessionArgs?.({ permissionMode, model })).toEqual(argv);
  }
);

test.each([
  ["auto-edits", "fx has no edits-only mode: pick supervised, auto or full access."],
  ["plan", "fx has no read-only mode: pick supervised, auto or full access."],
] as const)("fx refuses %s before spawning", async (permissionMode, message) => {
  const errors = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const driver = yield* makeAcpDriver({
          harness: FX,
          binaryPath: () => {
            throw new Error("fx was looked up for a refused permission mode");
          },
        });

        const settings = { cwd: "/repo", model: null, permissionMode };

        if (driver.validatePermissionMode === undefined) throw new Error("Missing mode validation");
        const validated = yield* Effect.flip(driver.validatePermissionMode(settings));

        const opened = yield* Effect.flip(
          driver.open({
            ...settings,
            sessionId: SessionId.make("fx-refused"),
            effort: null,
            resumeCursor: null,
          })
        );

        return [validated.message, opened.message];
      })
    )
  );

  expect(errors).toEqual([message, message]);
});

test("fx lists only the current provider's Models from the recorded configuration", () => {
  const id = ask.find(({ message }) => message.method === "session/new")?.message.id;

  const result = ask.find((frame) => frame.from === "agent" && frame.message.id === id)?.message
    .result;

  const session = Schema.decodeUnknownSync(P.NewSessionResponse)(result);
  const models = toModels(session.configOptions ?? [], FX.modelOptionId);

  expect(models.find((model) => model.isDefault)?.id).toBe("gpt-6.2-sol");
  expect(models.map((model) => model.id)).toContain("gpt-6.2-astra");
  expect(models.map((model) => model.id)).not.toContain("codex");
  expect(models.map((model) => model.id)).not.toContain("true");
  expect(models[0]?.defaultEffort).toBe("medium");
});

test("fx never lists a retired Daybreak id, though its live configuration still offers one", () => {
  const id = ask.find(({ message }) => message.method === "session/new")?.message.id;

  const result = ask.find((frame) => frame.from === "agent" && frame.message.id === id)?.message
    .result;

  const session = Schema.decodeUnknownSync(P.NewSessionResponse)(result);
  const offered = (session.configOptions ?? []).flatMap((option) => choices(option));

  expect(offered.map((choice) => choice.value)).toContain("gpt-daybreak-blue-latest");
  expect(
    toModels(session.configOptions ?? [], FX.modelOptionId).map((model) => model.id)
  ).not.toContain("gpt-daybreak-blue-latest");
});

test("fx ask requests approval and Polaris answers only for its injected pre-approved tools", () => {
  const injected = new Set(["polaris", "polaris_desktop"]);

  const turnId = TurnId.make("ask");

  const translator = newTranslator("/repo", {
    emit: () => {},
    onModeChanged: () => {},
    onConfigOptions: () => {},
  });

  const permissions = ask.flatMap(({ from, message }) => {
    if (from !== "agent") return [];

    if (message.method === "session/update") {
      const { update } = Schema.decodeUnknownSync(P.SessionNotification)(message.params);
      const decoded = Schema.decodeUnknownOption(P.SessionUpdate)(update);

      if (Option.isSome(decoded)) translator.update(turnId, decoded.value);
    }

    if (message.method !== "session/request_permission") return [];

    const request = Schema.decodeUnknownSync(P.RequestPermissionParams)(message.params);
    const known = translator.announcedToolCall(request.toolCall.toolCallId);

    return [{ ...request, known }];
  });

  const approved = permissions.filter(
    ({ toolCall, known }) =>
      autoAllowed("supervised", toolCall.kind) || FX.preApproved?.(toolCall, injected, known)
  );

  expect(permissions).toHaveLength(7);
  expect(approved.map(({ toolCall }) => toolCall.name)).toEqual([
    "mcp_polaris_visualize",
    "mcp_polaris_verdict",
    "mcp_polaris_desktop_snapshot",
  ]);

  for (const { options, toolCall, known } of approved) {
    expect(allowOnce(options)).toEqual({
      outcome: { outcome: "selected", optionId: "allow_once" },
    });
    expect(FX.preApproved?.(toolCall, new Set(), known)).toBe(false);
  }

  expect(requests(auto, "session/request_permission")).toHaveLength(0);
});

test.each([
  ["polaris_browser", "search", true],
  ["polaris_browser", "describe", true],
  ["polaris_browser", "call", false],
  ["polaris_1", "verdict", true],
  ["polaris_2", "verdict", false],
  ["polaris_1", "visualize_extra", false],
  ["polaris_desktop", "snapshot", true],
  ["polaris_desktop_x", "foo", false],
  ["polaris_desktop_mouse", "click", false],
] as const)("fx checks the exact server of %s.%s", (server, tool, allowed) => {
  const call = { toolCallId: "call", name: `mcp_${server}_${tool}`, kind: "other" } as const;
  const injected = new Set(["polaris_1", "polaris_desktop", "polaris_browser"]);
  const known = { ...call, _meta: { fx: { toolCall: { mcp: { server, tool } } } } };

  expect(FX.preApproved?.(call, injected, known)).toBe(allowed);
});

test("fx asks if a desktop alias has no announced identity or belongs to another call", () => {
  const call = { toolCallId: "call", name: "mcp_polaris_desktop_snapshot", kind: "other" } as const;
  const injected = new Set(["polaris_desktop"]);

  const known = {
    ...call,
    toolCallId: "different-call",
    _meta: { fx: { toolCall: { mcp: { server: "polaris_desktop", tool: "snapshot" } } } },
  };

  expect(FX.preApproved?.(call, injected)).toBe(false);
  expect(FX.preApproved?.(call, injected, known)).toBe(false);
});

test.each([
  ["ask", ask],
  ["auto", auto],
] as const)("fx translates recorded %s tool activity and reply", (mode, frames) => {
  const events: Array<HarnessEvent> = [];
  const turnId = TurnId.make("turn");

  const translator = newTranslator("/repo", {
    emit: (event) => events.push(event),
    onModeChanged: () => {},
    onConfigOptions: () => {},
  });

  for (const { message } of requests(frames, "session/update")) {
    const { update } = Schema.decodeUnknownSync(P.SessionNotification)(message.params);
    const decoded = Schema.decodeUnknownOption(P.SessionUpdate)(update);

    if (Option.isSome(decoded)) translator.update(turnId, decoded.value);
  }

  translator.endTurn(turnId);

  const items = events.flatMap((event) =>
    HarnessEvent.$is("ItemCompleted")(event) ? [event.item] : []
  );

  const visualize = items
    .filter(TurnItem.guards.ToolCall)
    .find((item) => item.name === "mcp_polaris_visualize");

  expect(visualize).toMatchObject({ status: "completed" });

  if (mode === "auto") {
    expect(visualize?.mcp).toBeNull();

    const envelope = Schema.decodeUnknownSync(
      Schema.fromJsonString(
        Schema.Struct({ server: Schema.String, tool: Schema.String, result: Schema.Unknown })
      ),
      { onExcessProperty: "error" }
    )(visualize?.output);

    expect(envelope).toMatchObject({
      server: "polaris",
      tool: "mcp_polaris_visualize",
      result: { isError: false },
    });
  }

  expect(items.find(TurnItem.guards.CommandExecution)).toMatchObject({
    output: "shell: hello\n",
    status: "completed",
  });
  expect(TurnItem.guards.AssistantMessage(items.at(-1))).toBe(true);
  expect(items.some(TurnItem.guards.FileChange)).toBe(false);
});

const replyOf = (updates: ReadonlyArray<P.SessionUpdate>, harness: "fx" | "cursor" = "fx") => {
  const events: Array<HarnessEvent> = [];
  const diagnostics: Array<string> = [];
  const turnId = TurnId.make("turn");

  const translator = newTranslator("/repo", {
    harness,
    emit: (event) => events.push(event),
    onModeChanged: () => {},
    onConfigOptions: () => {},
    onDiagnostic: (text) => diagnostics.push(text),
  });

  for (const update of updates) translator.update(turnId, update);
  translator.endTurn(turnId);

  const replies = events.flatMap((event) =>
    HarnessEvent.$is("ItemCompleted")(event) && TurnItem.guards.AssistantMessage(event.item)
      ? [event.item.text]
      : []
  );

  return { replies, diagnostics };
};

const said = (messageId: string, text: string): P.SessionUpdate => ({
  sessionUpdate: "agent_message_chunk",
  messageId,
  content: { type: "text", text },
});

test.each([
  ["ask", ask],
  ["auto", auto],
] as const)(
  "fx's recorded %s start-up notices go to the log, not the reply (ENG-1289)",
  (_, frames) => {
    const updates = requests(frames, "session/update").flatMap(({ message }) => {
      const { update } = Schema.decodeUnknownSync(P.SessionNotification)(message.params);

      return Option.toArray(Schema.decodeUnknownOption(P.SessionUpdate)(update));
    });

    const { replies, diagnostics } = replyOf(updates);

    expect(diagnostics).toHaveLength(2);
    expect(diagnostics[0]).toStartWith("skill discovery warning: candidate ");
    expect(diagnostics[1]).toBe(
      "[context] skill descriptions shortened: 190; source=compiled default"
    );
    expect(replies.join("\n")).not.toMatch(/skill discovery|\[context\]/);
    expect(replies.length).toBeGreaterThan(0);
  }
);

test("a reply that quotes one of fx's notices keeps it", () => {
  const notice = "[context] skill descriptions shortened: 3";

  expect(replyOf([said("m", "It printed:\n"), said("m", notice)])).toEqual({
    replies: [`It printed:\n${notice}`],
    diagnostics: [],
  });
  expect(replyOf([said("m", `${notice}\nmeans fx cut them.`)]).diagnostics).toEqual([]);
  expect(replyOf([said("m", "[context] matters here")]).replies).toEqual([
    "[context] matters here",
  ]);
  expect(replyOf([said("m", notice)], "cursor").replies).toEqual([notice]);
});
