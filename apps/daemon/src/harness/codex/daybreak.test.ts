import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  DAYBREAK_UNAVAILABLE_ON_MODEL,
  daybreakAccessOf,
  MODEL_ACCESS_DENIED,
  ModelAccessDenied,
  modelAccessDenied,
  SessionId,
  TurnId,
} from "@polaris/protocol";
import { Effect, Exit, Option, Schema } from "effect";
import { HarnessEvent } from "../HarnessDriver.ts";
import { turnStartParams } from "./turnStart.ts";
import { makeCodexDriver } from "./CodexDriver.ts";
import type { Json } from "./protocol.ts";
import { toModel, listCodexModelAccess } from "./models.ts";
import { type FakeConnection, type Handler, startFakeAppServer } from "./testing/FakeAppServer.ts";
import { cleanup, scripted, sessionWith, THREAD, turn } from "./testing/session.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";

const SOL = "gpt-6-sol";

const decodeStart = Schema.decodeUnknownSync(
  Schema.Struct({
    model: Schema.optional(Schema.String),
    cyberAccessProgram: Schema.optional(Schema.String),
  })
);

const decodeSettings = Schema.decodeUnknownSync(
  Schema.Struct({
    collaborationMode: Schema.Struct({ settings: Schema.Struct({ model: Schema.String }) }),
  })
);

afterEach(() => {
  for (const fn of cleanup.splice(0)) fn();
});

/** A `model/list` row as codex 0.177 reports it. */
const row = (
  model: string,
  programs: { cyber: Array<string>; daybreakAvailability?: string } | null
) => ({
  id: model,
  model,
  displayName: model,
  description: "",
  hidden: false,
  supportedReasoningEfforts: [{ reasoningEffort: "medium", description: "" }],
  defaultReasoningEffort: "medium",
  isDefault: false,
  availableAccessPrograms: programs,
});

const GRANTED = [
  row("gpt-6-sol", { cyber: ["standard", "daybreakBlue"], daybreakAvailability: "available" }),
  row("gpt-6.3-astra", { cyber: ["standard"], daybreakAvailability: "unavailableForModel" }),
  row("gpt-6-luna", { cyber: ["standard", "daybreakBlue"], daybreakAvailability: "available" }),
];

const listing = (rows: ReadonlyArray<Json>) =>
  scripted((request, conn) => {
    if (request.method === "model/list") return conn.reply({ data: rows, nextCursor: null });
    conn.reply({});
  });

const completeTurns = (rows: ReadonlyArray<Json>, error: Json = null): Handler => {
  let n = 0;

  return scripted((request, conn: FakeConnection) => {
    if (request.method === "model/list") return conn.reply({ data: rows, nextCursor: null });

    if (request.method !== "turn/start") return conn.reply({});
    const id = `ct${++n}`;
    conn.reply({ turn: turn(id) });
    conn.notify("turn/completed", {
      threadId: THREAD,
      turn: turn(id, error === null ? "completed" : "failed", error),
    });
  });
};

const send = (n: number, model: string | null) => ({
  turnId: TurnId.make(`t${n}`),
  prompt: "hi",
  attachments: [],
  model,
  effort: null,
});

describe("Daybreak access from model/list", () => {
  test.each([
    ["Daybreak Blue offered and available is granted", GRANTED, "granted"],
    [
      "Daybreak Blue needing enrollment is not granted",
      [row(SOL, { cyber: ["daybreakBlue"], daybreakAvailability: "enrollmentRequired" })],
      "notGranted",
    ],
    [
      "a catalog with programs but no Daybreak Blue is not granted",
      [row("gpt-6-sol", { cyber: ["standard"] })],
      "notGranted",
    ],
    [
      "a catalog without access-program data is unknown",
      [
        row(SOL, null),
        row("gpt-6-luna", { cyber: ["daybreakBlue"], daybreakAvailability: "default" }),
      ],
      "unknown",
    ],
  ] as const)("%s", (_name, rows, access) => {
    expect(daybreakAccessOf(rows.map(toModel))).toBe(access);
  });

  test.each([
    ["available", ["standard"], "unavailable"],
    ["enrollmentRequired", ["standard"], "enrollmentRequired"],
    ["unavailableForModel", ["daybreakBlue"], "unavailable"],
    ["default", ["daybreakBlue"], undefined],
    ["future", ["daybreakBlue"], undefined],
  ] as const)("a %s row with %j maps to %s", (daybreakAvailability, cyber, expected) => {
    expect(toModel(row(SOL, { cyber: [...cyber], daybreakAvailability })).daybreak).toBe(expected);
  });

  test("the listing carries the account's access and reports availability without gating a Model", async () => {
    const dir = newTempDir("pcd-", { short: true });
    cleanup.push(() => removeTempDir(dir));
    const socketPath = join(dir, "s.sock");
    const server = startFakeAppServer(socketPath, listing(GRANTED));
    cleanup.push(server.stop);

    const { models, access } = await Effect.runPromise(
      listCodexModelAccess({ codexPath: "/nonexistent/codex", socketPath, clientVersion: "1" })
    );

    expect(access).toEqual({ daybreak: "granted", cvp: "unknown" });
    expect(models.map((m) => [m.id, m.security, m.gate, m.daybreak])).toEqual([
      [SOL, false, null, "available"],
      ["gpt-6.3-astra", false, null, "unavailable"],
      ["gpt-6-luna", false, null, "available"],
    ]);
  });
});

describe("Daybreak Blue sessions", () => {
  test.each([false, true])(
    "a stable connection omits the experimental program on both requests (Daybreak: %s)",
    (daybreak) => {
      const { params, older } = turnStartParams(
        { threadId: THREAD, readOnly: false, experimentalApi: false },
        {
          input: [],
          permissionMode: "supervised",
          pick: { model: SOL, effort: null, daybreak },
        }
      );

      for (const request of [params, older])
        expect(request).not.toHaveProperty("cyberAccessProgram");
    }
  );

  test("only a Daybreak Blue Turn requests daybreakBlue, and daybreakRed is never sent", async () => {
    const { server } = await sessionWith(makeCodexDriver)(
      completeTurns(GRANTED),
      ({ session, waitFor }) =>
        Effect.gen(function* () {
          yield* session.sendTurn(send(1, SOL));
          yield* waitFor("TurnEnded", (e) => e.turnId === "t1");
          yield* session.sendTurn(send(2, SOL));
          yield* waitFor("TurnEnded", (e) => e.turnId === "t2");
          yield* session.sendTurn({ ...send(3, SOL), daybreak: false });
          yield* waitFor("TurnEnded", (e) => e.turnId === "t3");
        }),
      { model: SOL, daybreak: true }
    );

    expect(server.requests("initialize")[0]?.params).toMatchObject({
      capabilities: { experimentalApi: true },
    });
    const starts = server.requests("turn/start").map((r) => decodeStart(r.params));
    expect(starts.map((p) => [p.model, p.cyberAccessProgram])).toEqual([
      [SOL, "daybreakBlue"],
      [SOL, "daybreakBlue"],
      [SOL, "standard"],
    ]);
    expect(JSON.stringify(server.received)).not.toContain("daybreakRed");
  });

  test("a switch to a Model without Daybreak is refused before turn/start", async () => {
    const { server, result } = await sessionWith(makeCodexDriver)(
      completeTurns(GRANTED),
      ({ session }) => Effect.exit(session.sendTurn(send(1, "gpt-6.3-astra"))),
      { model: SOL, daybreak: true }
    );

    const refusal = Option.getOrThrow(Exit.findErrorOption(result));
    expect(refusal.message).toBe(DAYBREAK_UNAVAILABLE_ON_MODEL);
    expect(refusal.denied).toBeUndefined();
    expect(refusal.notSubmitted).toBe(true);
    expect(server.requests("turn/start")).toEqual([]);
    expect(server.requests("initialize")[0]?.params).toMatchObject({
      capabilities: { experimentalApi: true },
    });
  });

  test("without Daybreak access the session is refused with a typed error, never substituted", async () => {
    const dir = newTempDir("pcd-", { short: true });
    cleanup.push(() => removeTempDir(dir));
    const socketPath = join(dir, "s.sock");

    const notGranted = [
      row(SOL, { cyber: ["daybreakBlue"], daybreakAvailability: "enrollmentRequired" }),
    ];

    const server = startFakeAppServer(socketPath, completeTurns(notGranted));
    cleanup.push(server.stop);

    const exit = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const driver = yield* makeCodexDriver({
            socketPath,
            spawnAppServer: false,
            codexPath: "/opt/codex/bin/codex",
          });

          return yield* Effect.exit(
            driver.open({
              sessionId: SessionId.make("s1"),
              cwd: "/repo",
              permissionMode: "supervised",
              model: SOL,
              daybreak: true,
              effort: null,
              resumeCursor: null,
            })
          );
        })
      )
    );

    expect(Option.getOrUndefined(Exit.findErrorOption(exit))).toMatchObject({
      message: MODEL_ACCESS_DENIED.daybreak,
      denied: modelAccessDenied("codex", SOL, "daybreak"),
    });
    expect(server.requests("thread/start")).toEqual([]);
    expect(server.requests("turn/start")).toEqual([]);
  });

  test("native /review cannot start without the requested program", async () => {
    const { server, result } = await sessionWith(makeCodexDriver)(
      completeTurns(GRANTED),
      ({ session }) =>
        Effect.flip(session.sendTurn({ ...send(1, SOL), prompt: "/review my changes" })),
      { model: SOL, daybreak: true }
    );

    expect(result.message).toContain("/review can't run with Daybreak");
    expect(result.notSubmitted).toBe(true);
    expect(server.requests("review/start")).toHaveLength(0);
    expect(server.requests("turn/start")).toHaveLength(0);
  });

  test("native /compact still runs after enabling Daybreak and surfaces cyberPolicy once", async () => {
    const handler = scripted((request, conn) => {
      if (request.method === "model/list") return conn.reply({ data: GRANTED, nextCursor: null });
      conn.reply({});

      if (request.method !== "thread/compact/start") return;
      conn.notify("turn/started", { threadId: THREAD, turn: turn("compact") });
      conn.notify("turn/completed", {
        threadId: THREAD,
        turn: turn("compact", "failed", {
          message: "cyber policy",
          codexErrorInfo: "cyberPolicy",
          additionalDetails: null,
        }),
      });
    });

    const { events, server } = await sessionWith(makeCodexDriver)(
      handler,
      ({ session, waitFor }) =>
        Effect.gen(function* () {
          yield* session.sendTurn({ ...send(1, SOL), prompt: "/compact", daybreak: true });
          yield* waitFor("TurnEnded");
        }),
      { model: SOL, daybreak: false }
    );

    expect(events.find(HarnessEvent.$is("TurnEnded"))).toMatchObject({
      status: "failed",
      error: MODEL_ACCESS_DENIED.daybreak,
    });
    expect(server.requests("thread/compact/start")).toHaveLength(1);
    expect(server.requests("turn/start")).toHaveLength(0);
  });

  test("a Model-specific 403 rechecks availability before Retry without denying enrollment", async () => {
    const error = {
      message: `unexpected status 403 Forbidden: {"detail":"Daybreak isn't available for this model. Turn off Daybreak or choose another model."}`,
      codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 403 } },
      additionalDetails: null,
    };

    const rows = [...GRANTED];

    const { events, server, result } = await sessionWith(makeCodexDriver)(
      completeTurns(rows, error),
      ({ session, waitFor }) =>
        Effect.gen(function* () {
          yield* session.sendTurn({ ...send(1, SOL), daybreak: true });
          yield* waitFor("TurnEnded");
          rows[0] = row(SOL, { cyber: ["standard"], daybreakAvailability: "unavailableForModel" });

          return yield* Effect.exit(session.sendTurn({ ...send(2, SOL), daybreak: true }));
        }),
      { model: SOL, daybreak: false }
    );

    expect(server.requests("model/list")).toHaveLength(2);
    expect(server.requests("turn/start")).toHaveLength(1);
    expect(Option.getOrThrow(Exit.findErrorOption(result))).toMatchObject({
      message: DAYBREAK_UNAVAILABLE_ON_MODEL,
      notSubmitted: true,
    });
    expect(server.requests("turn/start")[0]?.params).toMatchObject({
      model: SOL,
      cyberAccessProgram: "daybreakBlue",
    });
    const ended = events.find(HarnessEvent.$is("TurnEnded"));
    expect(ended?.error).toBe(DAYBREAK_UNAVAILABLE_ON_MODEL);
    expect(ended?.denied).toBeUndefined();
  });

  test("Codex's cyberPolicy on a Daybreak Blue Turn reads as missing Daybreak access", async () => {
    const error = {
      message: "cyber policy",
      codexErrorInfo: "cyberPolicy",
      additionalDetails: null,
    };

    const { events } = await sessionWith(makeCodexDriver)(
      completeTurns(GRANTED, error),
      ({ session, waitFor }) =>
        Effect.gen(function* () {
          yield* session.sendTurn(send(1, SOL));
          yield* waitFor("TurnEnded");
        }),
      { model: SOL, daybreak: true }
    );

    const ended = events.find(HarnessEvent.$is("TurnEnded"));
    expect(ended).toMatchObject({
      status: "failed",
      error: "Daybreak access isn't granted for this ChatGPT account",
    });
    expect(ended?.denied).toBeInstanceOf(ModelAccessDenied);
    expect(ended?.denied).toEqual(modelAccessDenied("codex", SOL, "daybreak"));
  });

  test("cyberPolicy on another Model is no access refusal", async () => {
    const error = {
      message: "cyber policy",
      codexErrorInfo: "cyberPolicy",
      additionalDetails: null,
    };

    const { events } = await sessionWith(makeCodexDriver)(
      completeTurns(GRANTED, error),
      ({ session, waitFor }) =>
        Effect.gen(function* () {
          yield* session.sendTurn(send(1, "gpt-6-sol"));
          yield* waitFor("TurnEnded");
        }),
      { model: "gpt-6-sol" }
    );

    const ended = events.find(HarnessEvent.$is("TurnEnded"));
    expect(ended?.error).toStartWith("OpenAI's cybersecurity policy stopped this Turn.");
    expect(ended?.denied).toBeUndefined();
  });

  test("in plan mode the collaboration settings carry the Model the program was chosen for", async () => {
    const base = completeTurns(GRANTED);

    // The thread starts on Daybreak Blue, as Codex reports it.
    const handler: Handler = (request, conn) =>
      request.method === "thread/start"
        ? conn.reply({ thread: { id: THREAD }, model: SOL })
        : base(request, conn);

    const { server } = await sessionWith(makeCodexDriver)(
      handler,
      ({ session, waitFor }) =>
        Effect.gen(function* () {
          for (const [n, model] of [
            [1, "gpt-6-luna"],
            [2, null],
            [3, SOL],
          ] as const) {
            yield* session.sendTurn(send(n, model));
            yield* waitFor("TurnEnded", (e) => e.turnId === `t${n}`);
          }
        }),
      { model: SOL, daybreak: true, permissionMode: "plan" }
    );

    const settings = server
      .requests("thread/settings/update")
      .map((r) => decodeSettings(r.params).collaborationMode.settings.model);

    const programs = server
      .requests("turn/start")
      .map((r) => decodeStart(r.params).cyberAccessProgram);

    expect(settings).toEqual(["gpt-6-luna", "gpt-6-luna", SOL]);
    expect(programs).toEqual(["daybreakBlue", "daybreakBlue", "daybreakBlue"]);
  });

  test("a Daybreak session whose plan settings can't be set refuses the Turn", async () => {
    const base = completeTurns(GRANTED);

    const handler: Handler = (request, conn) =>
      request.method === "thread/settings/update"
        ? conn.replyError(-32600, "settings refused")
        : base(request, conn);

    const { server, result } = await sessionWith(makeCodexDriver)(
      handler,
      ({ session }) => Effect.exit(session.sendTurn(send(1, SOL))),
      { model: SOL, daybreak: true, permissionMode: "plan" }
    );

    expect(Exit.isFailure(result)).toBe(true);
    expect(server.requests("turn/start")).toEqual([]);
  });
});
