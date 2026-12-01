/**
 * Antigravity CLI against frames recorded from the real `agy acp` 1.5.21
 * (`testing/fixtures/antigravity-turn.jsonl`, one supervised Turn: a file write, a command, and
 * two calls on a stdio `polaris` server). The real-agent run is `antigravity.slow.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type PermissionMode, TurnId, TurnItem } from "@polaris/protocol";
import { Option, Schema } from "effect";
import { HarnessEvent } from "../HarnessDriver.ts";
import { AcpCommands } from "./commands.ts";
import { ANTIGRAVITY, modeFor } from "./harnesses.ts";
import { toModels } from "./models.ts";
import { allowOnce, autoAllowed } from "./permissions.ts";
import * as P from "./protocol.ts";
import { newTranslator } from "./translate.ts";

const Frame = Schema.Struct({
  from: Schema.Literals(["client", "agent"]),
  message: Schema.Struct({
    id: Schema.optional(P.RpcId),
    method: Schema.optional(Schema.String),
    params: Schema.optional(Schema.Unknown),
    result: Schema.optional(Schema.Unknown),
  }),
});

const frames = readFileSync(
  join(import.meta.dir, "testing/fixtures/antigravity-turn.jsonl"),
  "utf8"
)
  .split("\n")
  .filter(Boolean)
  .map((line) => Schema.decodeUnknownSync(Schema.fromJsonString(Frame))(line));

const fromAgent = (method: string) =>
  frames.filter((f) => f.from === "agent" && f.message.method === method).map((f) => f.message);

const resultOf = (method: string) => {
  const call = frames.find((f) => f.from === "client" && f.message.method === method)?.message;

  return frames.find((f) => f.from === "agent" && f.message.id === call?.id && !f.message.method)
    ?.message.result;
};

const session = Schema.decodeUnknownSync(P.NewSessionResponse)(resultOf("session/new"));

/** The updates the driver reads, as `AcpSession` decodes them (commands are read apart). */
const updates = fromAgent("session/update").flatMap(({ params }) => {
  const { update } = Schema.decodeUnknownSync(P.SessionNotification)(params);

  return Option.toArray(Schema.decodeUnknownOption(P.SessionUpdate)(update));
});

const permissions = fromAgent("session/request_permission").map(({ params }) =>
  Schema.decodeUnknownSync(P.RequestPermissionParams)(params)
);

/** The servers a worker session is handed. */
const INJECTED = new Set(["polaris", "polaris_1", "polaris_browser", "polaris_desktop"]);

/** Whether Polaris answers a recorded request itself, as `AcpSession` decides it. */
const answeredByPolaris = (mode: PermissionMode, request: P.RequestPermissionParams) =>
  (autoAllowed(mode, request.toolCall.kind) ||
    ANTIGRAVITY.preApproved?.(request.toolCall, INJECTED)) === true &&
  allowOnce(request.options) !== null;

describe("Antigravity CLI, from a recorded agy acp session", () => {
  test("each permission mode selects agy's own mode; full access runs under auto", () => {
    const available = (session.modes?.availableModes ?? []).map((m) => m.id);

    const modes: ReadonlyArray<PermissionMode> = [
      "supervised",
      "auto-edits",
      "auto",
      "plan",
      "full-access",
    ];

    expect(modes.map((mode) => modeFor(mode, available))).toEqual([
      "default",
      "accept-edits",
      "auto",
      "plan",
      "auto",
    ]);
  });

  test("Models are agy's model option, each with its thought levels", () => {
    const models = toModels(session.configOptions ?? []);

    expect(models.find((m) => m.isDefault)?.id).toBe("gemini-4-neon");
    expect(models.map((m) => m.id)).toContain("claude-opus-5-5");
    expect(new Set(models.map((m) => m.efforts.join(",")))).toEqual(
      new Set(["low,medium,high,xhigh"])
    );
    expect(models[0]?.defaultEffort).toBe("high");
  });

  test("its /browser is hidden (polaris_browser is the browser); the rest pass through as text", () => {
    const commands = new AcpCommands();

    const [reported] = fromAgent("session/update")
      .map(({ params }) =>
        Schema.decodeUnknownOption(Schema.Struct({ update: P.AvailableCommandsUpdate }))(params)
      )
      .flatMap((decoded) => (Option.isSome(decoded) ? [decoded.value.update] : []));

    if (reported === undefined) throw new Error("the fixture reports no commands");
    commands.record("/repo", reported, ANTIGRAVITY.hiddenCommands);
    const listed = commands.list("/repo");

    const names = new Set(listed.map((c) => c.name));

    expect(names.has("browser")).toBe(false);
    expect(
      ["goal", "teamwork", "compact", "plan", "schedule", "boost"].filter((n) => !names.has(n))
    ).toEqual([]);
    expect(listed.every((c) => c.run === "text")).toBe(true);
  });

  test("supervised asks for the write, the command and progress; visualize is pre-approved", () => {
    expect(permissions.map((p) => [p.toolCall.name, answeredByPolaris("supervised", p)])).toEqual([
      ["write_file", false],
      ["run_command", false],
      ["mcp_polaris_visualize", true],
      ["mcp_polaris_progress", false],
    ]);
  });

  test("full access answers every request agy still sends under auto, once", () => {
    expect(permissions.every((p) => answeredByPolaris("full-access", p))).toBe(true);
    expect(permissions.map((p) => allowOnce(p.options))).toEqual(
      permissions.map(() => ({ outcome: { outcome: "selected", optionId: "allow" } }))
    );
  });

  test("polaris_desktop tools are pre-approved by agy's name for them; other servers' aren't", () => {
    const call = (name: string) => ({ toolCallId: "t", name, kind: "other" as const });

    expect(ANTIGRAVITY.preApproved?.(call("mcp_polaris_desktop_click"), INJECTED)).toBe(true);
    expect(ANTIGRAVITY.preApproved?.(call("mcp_polaris_1_visualize"), INJECTED)).toBe(true);
    expect(
      ANTIGRAVITY.preApproved?.(call("mcp_polaris_browser_agent_browser_open"), INJECTED)
    ).toBe(false);
    expect(ANTIGRAVITY.preApproved?.(call("mcp_other_visualize"), INJECTED)).toBe(false);
  });

  test("agy's pre-approvals hold only for MCP calls on servers this session was handed", () => {
    const visualize = { toolCallId: "t", name: "mcp_polaris_1_visualize", kind: "other" as const };

    expect(ANTIGRAVITY.preApproved?.(visualize, new Set(["polaris"]))).toBe(false);
    expect(ANTIGRAVITY.preApproved?.({ ...visualize, kind: "execute" }, INJECTED)).toBe(false);
    expect(
      ANTIGRAVITY.preApproved?.(
        { toolCallId: "t", name: "mcp_polaris_desktop_click", kind: "other" },
        new Set(["polaris"])
      )
    ).toBe(false);
  });

  test("the Turn reads as a file change, a command with its exit code, two tool calls and a reply", () => {
    const events: Array<HarnessEvent> = [];
    const turnId = TurnId.make("t-1");

    const translator = newTranslator("/repo", {
      emit: (event) => events.push(event),
      onModeChanged: () => {},
      onConfigOptions: () => {},
    });

    for (const update of updates) translator.update(turnId, update);
    translator.endTurn(turnId);

    const items = events.flatMap((e) => (HarnessEvent.$is("ItemCompleted")(e) ? [e.item] : []));

    expect(items.map((item) => item._tag)).toEqual([
      "Reasoning",
      "FileChange",
      "CommandExecution",
      "ToolCall",
      "ToolCall",
      "AssistantMessage",
    ]);
    const [, change, command, visualize] = items;

    expect(TurnItem.guards.FileChange(change) && change.changes).toMatchObject([
      { path: "/repo/notes.txt", kind: "add" },
    ]);
    expect(command).toMatchObject({ command: "cat notes.txt", exitCode: 0, status: "completed" });
    expect(visualize).toMatchObject({ name: "mcp_polaris_visualize", status: "completed" });
    expect(events.find(HarnessEvent.$is("TitleSuggested"))?.title).toBeTruthy();
    expect(events.filter(HarnessEvent.$is("ContextUsed")).at(-1)).toMatchObject({
      windowTokens: 1_048_576,
    });
  });
});
