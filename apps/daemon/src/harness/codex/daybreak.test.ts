import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { MODEL_ACCESS_DENIED, modelAccessDenied, SessionId, TurnId } from "@polaris/protocol";
import { Effect, Exit, Option, Schema } from "effect";
import { HarnessEvent } from "../HarnessDriver.ts";
import { makeCodexDriver } from "./CodexDriver.ts";
import type { Json } from "./protocol.ts";
import { daybreakAccess, listCodexModelAccess } from "./models.ts";
import { type FakeConnection, type Handler, startFakeAppServer } from "./testing/FakeAppServer.ts";
import { cleanup, scripted, sessionWith, THREAD, turn } from "./testing/session.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";

const DAYBREAK_BLUE = "gpt-daybreak-blue-latest";

const decodeStart = Schema.decodeUnknownSync(
  Schema.Struct({
    model: Schema.optional(Schema.String),
    cyberAccessProgram: Schema.optional(Schema.String),
  })
);

afterEach(() => {
  for (const fn of cleanup.splice(0)) fn();
});

/** A `model/list` row as codex 0.172 reports it. */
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
  row(DAYBREAK_BLUE, { cyber: ["daybreakBlue"], daybreakAvailability: "available" }),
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
      [row(DAYBREAK_BLUE, { cyber: ["daybreakBlue"], daybreakAvailability: "enrollmentRequired" })],
      "notGranted",
    ],
    [
      "a catalog with programs but no Daybreak Blue is not granted",
      [row("gpt-6-sol", { cyber: ["standard"] })],
      "notGranted",
    ],
    [
      "a catalog without access-program data is unknown",
      [row(DAYBREAK_BLUE, null), row("gpt-6-sol", null)],
      "unknown",
    ],
  ] as const)("%s", (_name, rows, access) => {
    expect(daybreakAccess(rows)).toBe(access);
  });

  test("the listing carries the account's access and flags Daybreak Blue as security", async () => {
    const dir = newTempDir("pcd-", { short: true });
    cleanup.push(() => removeTempDir(dir));
    const socketPath = join(dir, "s.sock");
    const server = startFakeAppServer(socketPath, listing(GRANTED));
    cleanup.push(server.stop);

    const { models, access } = await Effect.runPromise(
      listCodexModelAccess({ codexPath: "/nonexistent/codex", socketPath, clientVersion: "1" })
    );

    expect(access).toEqual({ daybreak: "granted", cvp: "unknown" });
    expect(models.map((m) => [m.id, m.security, m.gate])).toEqual([
      ["gpt-6-sol", false, null],
      [DAYBREAK_BLUE, true, "daybreak"],
    ]);
  });
});

describe("Daybreak Blue sessions", () => {
  test("only a Daybreak Blue Turn requests daybreakBlue, and daybreakRed is never sent", async () => {
    const { server } = await sessionWith(makeCodexDriver)(
      completeTurns(GRANTED),
      ({ session, waitFor }) =>
        Effect.gen(function* () {
          yield* session.sendTurn(send(1, DAYBREAK_BLUE));
          yield* waitFor("TurnEnded", (e) => e.turnId === "t1");
          yield* session.sendTurn(send(2, "gpt-6-sol"));
          yield* waitFor("TurnEnded", (e) => e.turnId === "t2");
          yield* session.sendTurn(send(3, null));
          yield* waitFor("TurnEnded", (e) => e.turnId === "t3");
        }),
      { model: DAYBREAK_BLUE }
    );

    expect(server.requests("initialize")[0]?.params).toMatchObject({
      capabilities: { experimentalApi: true },
    });
    const starts = server.requests("turn/start").map((r) => decodeStart(r.params));
    expect(starts.map((p) => [p.model, p.cyberAccessProgram])).toEqual([
      [DAYBREAK_BLUE, "daybreakBlue"],
      ["gpt-6-sol", undefined],
      [undefined, undefined],
    ]);
    expect(JSON.stringify(server.received)).not.toContain("daybreakRed");
  });

  test("a Daybreak Blue Turn in a session opened on another Model is refused, not run", async () => {
    const { server, result } = await sessionWith(makeCodexDriver)(
      completeTurns(GRANTED),
      ({ session }) => Effect.exit(session.sendTurn(send(1, DAYBREAK_BLUE))),
      { model: "gpt-6-sol" }
    );

    expect(Exit.isFailure(result)).toBe(true);
    expect(server.requests("turn/start")).toEqual([]);
    expect(server.requests("initialize")[0]?.params).toMatchObject({
      capabilities: { experimentalApi: false },
    });
  });

  test("without Daybreak access the session is refused with a typed error, never substituted", async () => {
    const dir = newTempDir("pcd-", { short: true });
    cleanup.push(() => removeTempDir(dir));
    const socketPath = join(dir, "s.sock");

    const notGranted = [
      row("gpt-6-sol", { cyber: ["standard"], daybreakAvailability: "unavailableForModel" }),
      row(DAYBREAK_BLUE, { cyber: ["daybreakBlue"], daybreakAvailability: "enrollmentRequired" }),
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
              model: DAYBREAK_BLUE,
              effort: null,
              resumeCursor: null,
            })
          );
        })
      )
    );

    expect(Option.getOrUndefined(Exit.findErrorOption(exit))).toMatchObject({
      message: MODEL_ACCESS_DENIED.daybreak,
      denied: modelAccessDenied("codex", DAYBREAK_BLUE, "daybreak"),
    });
    expect(server.requests("thread/start")).toEqual([]);
    expect(server.requests("turn/start")).toEqual([]);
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
          yield* session.sendTurn(send(1, DAYBREAK_BLUE));
          yield* waitFor("TurnEnded");
        }),
      { model: DAYBREAK_BLUE }
    );

    expect(events.find(HarnessEvent.$is("TurnEnded"))).toMatchObject({
      status: "failed",
      error: "Daybreak access isn't granted for this ChatGPT account",
    });
  });
});
