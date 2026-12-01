import { afterEach, describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { HarnessEvent } from "../HarnessDriver.ts";
import { events as eventsFor, readFixture } from "./testing/events.ts";
import { FAKE_SESSION_ID, type FakeServer } from "./testing/FakeServer.ts";
import { ofTag, stopFakes, turnInput, withSession } from "./testing/FakeServer.ts";

const ev = eventsFor(FAKE_SESSION_ID);

const COMPACT = `POST /api/session/${FAKE_SESSION_ID}/compact`;

const FABLE = { id: "claude-fable-5-2", providerID: "anthropic" };

const withFable = (fake: FakeServer) =>
  fake.respond("GET /api/model", () => ({
    data: [{ ...FABLE, name: "Fable", status: "active", limit: { context: 400_000 } }],
  }));

afterEach(stopFakes);

/** A Turn whose one model call carried 180k tokens. */
const largeTurn = [
  ev.started(),
  ev.stepStarted("msg_a1", FABLE),
  ev.stepEnded("msg_a1", { input: 2_000, cached: 177_000, output: 1_000 }),
  ev.succeeded(),
];

describe("OpenCode context usage and compaction", () => {
  test("/compact compacts the session and reports the window the summary left", async () => {
    const { events, fake } = await withSession(
      ({ session, emit, waitFor, until, fake: server }) =>
        Effect.gen(function* () {
          yield* until(() => server.sent("GET /api/model").length > 0, "the Models' windows");
          yield* session.sendTurn(turnInput("turn-1", "fix the parser"));
          emit(...largeTurn);
          yield* waitFor("TurnEnded");
          yield* session.sendTurn(turnInput("turn-2", "/compact"));
          emit(
            ev.started(),
            ev.compactionStarted("manual"),
            ev.compactionEnded("manual", { input: 180_000, cached: 0, output: 3_200 }),
            ev.succeeded()
          );
          yield* waitFor("TurnEnded", (e) => e.turnId === "turn-2");
        }),
      { setup: withFable }
    );

    expect(fake.sent(COMPACT).map((r) => r.body)).toEqual([{}]);
    expect(fake.sent(`POST /api/session/${FAKE_SESSION_ID}/prompt`)).toHaveLength(1);
    expect(ofTag(events, "ContextUsed")).toEqual([
      HarnessEvent.ContextUsed({ usedTokens: 180_000, windowTokens: 400_000 }),
      HarnessEvent.ContextUsed({
        usedTokens: 3_200,
        windowTokens: 400_000,
        compacted: { trigger: "manual", beforeTokens: 180_000, afterTokens: 3_200 },
      }),
    ]);
    expect(ofTag(events, "TurnEnded").at(-1)).toMatchObject({
      turnId: "turn-2",
      status: "completed",
    });
  });

  test("OpenCode compacting a full window on its own is reported as auto, without a size it didn't count", async () => {
    const { events } = await withSession(
      ({ session, emit, waitFor }) =>
        Effect.gen(function* () {
          yield* session.sendTurn(turnInput("turn-1", "keep going"));
          emit(
            ...largeTurn.slice(0, 3),
            ev.compactionStarted("auto"),
            ev.compactionEnded("auto"),
            ev.succeeded()
          );
          yield* waitFor("TurnEnded");
        }),
      { setup: withFable }
    );

    expect(ofTag(events, "ContextUsed").at(-1)).toMatchObject({
      usedTokens: 180_000,
      compacted: { trigger: "auto", beforeTokens: 180_000, afterTokens: null },
    });
  });

  test("a real /compact, replayed from a 2.4.3 trace: the summary's size is the window, and the Turn ends", async () => {
    const sessionId = "ses_dcc81ad4effeHJAtSUuROBsAfd";

    const { events } = await withSession(
      ({ session, emit, waitFor }) =>
        Effect.gen(function* () {
          yield* session.sendTurn(turnInput("turn-1", "/compact"));
          emit(...readFixture("compact.jsonl"));
          yield* waitFor("TurnEnded");
        }),
      { sessionId }
    );

    expect(ofTag(events, "ContextUsed")).toEqual([
      HarnessEvent.ContextUsed({
        usedTokens: 175,
        windowTokens: null,
        compacted: { trigger: "manual", beforeTokens: null, afterTokens: 175 },
      }),
    ]);
    expect(ofTag(events, "TurnStarted")).toEqual([]);
    expect(ofTag(events, "TurnEnded")).toMatchObject([{ turnId: "turn-1", status: "completed" }]);
  });

  test("a compaction OpenCode refuses fails to send and leaves no Turn behind", async () => {
    const { result, fake } = await withSession(
      ({ session }) =>
        Effect.gen(function* () {
          const refused = yield* Effect.flip(session.sendTurn(turnInput("turn-1", "/compact")));
          yield* session.sendTurn(turnInput("turn-2", "hello"));

          return refused;
        }),
      {
        setup: (fake) =>
          fake.respond(COMPACT, () => new Response("nothing to compact", { status: 400 })),
      }
    );

    expect(result.message).toContain("nothing to compact");
    expect(fake.sent(`POST /api/session/${FAKE_SESSION_ID}/prompt`)).toHaveLength(1);
  });
});
