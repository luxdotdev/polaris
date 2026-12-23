/** A slow statement can be told apart in a Self-Trace, and who ran it (ENG-1335). */
import { expect, test } from "bun:test";
import { redactText } from "@polaris/client/redact";
import { SessionId, TurnId, WorkspaceId, type SelfSpan } from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import { EventStore } from "../../store/EventStore.ts";
import { spansOf } from "./testing.ts";
import { briefStatement } from "./tracer.ts";

/** The Self-Spans of `effect` on a new store, once it is open. */
const storeSpans = (effect: (store: EventStore["Service"]) => Effect.Effect<unknown, unknown>) =>
  Effect.runPromise(
    Effect.gen(function* () {
      return yield* spansOf(effect(yield* EventStore));
    }).pipe(Effect.provide(EventStore.layerSqlite(":memory:")))
  );

const textOf = (span: SelfSpan | undefined) => {
  const text = span?.attributes["db.query.text"];

  return Predicate.isString(text) ? text : "";
};

test("a fingerprint INSERT keeps one short text whatever its row count", async () => {
  const insertOf = async (lines: number) => {
    const spans = await storeSpans((store) =>
      store.origins.record({
        workspaceId: WorkspaceId.make("ws"),
        repoKey: "repo",
        sessionId: SessionId.make("s"),
        turnId: TurnId.make("t"),
        at: 0,
        fingerprints: Array.from({ length: lines }, (_, i) => ({ lineHash: `${i}`, path: "a" })),
      })
    );

    return textOf(spans.find((span) => textOf(span).includes("origin_fingerprints")));
  };

  const many = await insertOf(400);

  expect(many).toContain("INSERT OR IGNORE INTO origin_fingerprints");
  expect(many).toContain("line_hash");
  expect(many.length).toBeLessThan(250);
  expect(many).toBe(await insertOf(2));
});

test("the store's log and Turn reads name the span their statements run under", async () => {
  const sessionId = SessionId.make("s");

  const spans = await storeSpans((store) =>
    Effect.all([
      store.readEvents({ after: 0, upTo: 9, sessionId }),
      store.readTurns({ sessionId, beforeIndex: null, limit: null }),
      Effect.flatMap(store.credits, (credits) => credits.turns(sessionId)),
      Effect.flatMap(store.credits, (credits) => credits.senders(sessionId, 9)),
    ])
  );

  const names = new Map(spans.map((span) => [span.id, span.name]));

  expect(
    spans
      .filter((span) => span.name === "sql.execute")
      .map((span) => names.get(span.parentId ?? ""))
  ).toEqual([
    "EventStore.readEvents",
    "EventStore.readTurns",
    "EventStore.credits.turns",
    "EventStore.credits.senders",
  ]);
});

test("a column named like a credential hides its own placeholder, not the rest of the statement", () => {
  const brief = briefStatement(
    "SELECT at FROM origin_fingerprints WHERE repo_key = ? AND line_hash IN (?,?,?) AND path IN (?)"
  );

  expect(redactText(brief)).toContain("AND line_hash IN (?, …) AND path IN (?)");
});
