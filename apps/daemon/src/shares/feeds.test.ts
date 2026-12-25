import {
  ApprovalDecision,
  AsideAnswerer,
  AsideEntryId,
  AsideId,
  DomainEvent,
  foldAsideEvent,
  EventEnvelope,
  RequestId,
  Sequence,
  SessionStreamItem,
} from "@polaris/protocol";
import { expect, test } from "bun:test";
import { Effect, Predicate, Stream } from "effect";
import { approval, SESSION_ID, session } from "../push/push.testing.ts";
import { teammateSessionFeed } from "./feeds.ts";

const FEED = {
  sessionId: SESSION_ID,
  store: {
    model: Effect.succeed({ sessions: new Map(), worktrees: new Map(), sequence: 0 }),
    readTurns: () => Effect.succeed([]),
    readTurnItems: () => Effect.succeed(new Map()),
    readSubagents: () => Effect.succeed(new Map()),
    turnsNaming: () => Effect.succeed([]),
    readEvents: () => Effect.succeed([]),
    lastItems: () => Effect.succeed(new Map()),
    readTurn: () => Effect.succeed(null),
  },
};

const event = (domain: DomainEvent, sequence: number) =>
  SessionStreamItem.cases.Event.make({
    envelope: new EventEnvelope({
      sequence: Sequence.make(sequence),
      occurredAt: "2026-11-16T12:00:00.000Z",
      commandId: null,
      event: domain,
    }),
  });

const resolved = (id: string, decision: ApprovalDecision, sequence: number) =>
  event(
    DomainEvent.cases.ApprovalResolved.make({
      sessionId: SESSION_ID,
      requestId: RequestId.make(id),
      decision,
      resolvedBy: "MacBook",
    }),
    sequence
  );

test("a Teammate's session feed never shows the owner's Secret Requests or a secret provided", async () => {
  const feed = [
    SessionStreamItem.cases.Snapshot.make({
      sequence: Sequence.make(1),
      session,
      turns: [],
      pendingApprovals: [approval("s0", "secret"), approval("r0")],
    }),
    event(DomainEvent.cases.ApprovalRequested.make({ request: approval("s1", "secret") }), 2),
    event(DomainEvent.cases.ApprovalRequested.make({ request: approval("r1") }), 3),
    resolved("s1", ApprovalDecision.cases.Provided.make({}), 4),
    resolved("r1", ApprovalDecision.cases.Allow.make({ remember: false }), 5),
  ];

  const seen = await Effect.runPromise(
    Stream.runCollect(teammateSessionFeed(Stream.fromIterable(feed), FEED))
  );

  const pending = seen.flatMap((item) =>
    Predicate.isTagged(item, "Snapshot") ? item.pendingApprovals.map((r) => String(r.id)) : []
  );

  const sequences = seen.flatMap((item) =>
    Predicate.isTagged(item, "Event") ? [Number(item.envelope.sequence)] : []
  );

  expect(pending).toEqual(["r0"]);
  expect(sequences).toEqual([3, 5]);
});

test("a Teammate's session feed never shows the owner's Asides", async () => {
  const ids = {
    sessionId: SESSION_ID,
    asideId: AsideId.make("a1"),
    entryId: AsideEntryId.make("e1"),
  };

  const at = "2026-12-05T12:00:00.000Z";

  const asked = DomainEvent.cases.AsideAsked.make({
    ...ids,
    question: "Is it stuck?",
    answeredBy: AsideAnswerer.make({ harness: "codex", model: null }),
    askedAt: at,
  });

  const feed = [
    SessionStreamItem.cases.Snapshot.make({
      sequence: Sequence.make(1),
      session,
      turns: [],
      pendingApprovals: [approval("r0")],
      asides: foldAsideEvent([], asked),
    }),
    event(asked, 2),
    SessionStreamItem.cases.AsideDelta.make({
      asideId: ids.asideId,
      entryId: ids.entryId,
      text: "No",
      offset: 0,
    }),
    event(DomainEvent.cases.AsideAnswered.make({ ...ids, answer: "No.", endedAt: at }), 3),
    event(DomainEvent.cases.AsideCleared.make({ ...ids, clearedAt: at }), 4),
    event(DomainEvent.cases.ApprovalRequested.make({ request: approval("r1") }), 5),
  ];

  const seen = await Effect.runPromise(
    Stream.runCollect(teammateSessionFeed(Stream.fromIterable(feed), FEED))
  );

  expect(seen.map((item) => item._tag)).toEqual(["Snapshot", "Event"]);
  expect(seen[0]).toMatchObject({ pendingApprovals: [{ id: "r0" }] });
  expect(Predicate.isTagged(seen[0], "Snapshot") && (seen[0].asides ?? [])).toEqual([]);
  expect(seen[1]).toMatchObject({ envelope: { sequence: 5 } });
});
