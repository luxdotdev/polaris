import { expect, test } from "bun:test";
import {
  CommandId,
  ConstellationId,
  DomainEvent,
  EventEnvelope,
  HostStreamItem,
  ModelId,
  Sequence,
  SessionId,
  SessionStreamItem,
  Turn,
  TurnDetail,
  TurnId,
  TurnPage,
  TurnTrigger,
} from "@polaris/protocol";
import { Predicate, Schema } from "effect";
import { session } from "../constellation/delivery/testing.ts";
import {
  triggerHostItemsFor,
  triggerSessionItemsFor,
  triggerTurnPageFor,
} from "./triggerCompat.ts";

const AT = "2026-10-01T00:00:00.000Z";

const CID = ConstellationId.make("c1");

const turn = (trigger: TurnTrigger | null) =>
  new Turn({
    id: TurnId.make("t"),
    sessionId: SessionId.make("s"),
    index: 0,
    prompt: "Polaris · Build",
    trigger,
    attachments: [],
    model: ModelId.make("opus"),
    effort: "high",
    serviceTier: null,
    status: "working",
    checkpointBefore: null,
    checkpointAfter: null,
    startedAt: AT,
    endedAt: null,
  });

const envelope = (event: DomainEvent) =>
  new EventEnvelope({
    sequence: Sequence.make(7),
    occurredAt: AT,
    commandId: CommandId.make("c"),
    event,
  });

const polaris = {
  ConstellationDigest: TurnTrigger.cases.ConstellationDigest.make({ constellationId: CID }),
  WatchTurn: TurnTrigger.cases.WatchTurn.make({
    constellationId: CID,
    leadTurnIds: [TurnId.make("l1")],
    sinceRevision: 3,
  }),
  SubagentsReported: TurnTrigger.cases.SubagentsReported.make({
    reports: [
      { sessionId: SessionId.make("sub"), turnId: TurnId.make("child-turn"), name: "neon" },
    ],
  }),
};

/** What a Client built before ADR 0124 decodes: the one trigger it knew. */
const OldTrigger = Schema.NullOr(
  Schema.Struct({
    _tag: Schema.Literal("BackgroundTasksReported"),
    tasks: Schema.Array(Schema.Unknown),
  })
);

const oldDecodes = (sent: Turn) =>
  Schema.decodeUnknownSync(OldTrigger)(Schema.encodeSync(Turn)(sent).trigger ?? null);

test("a Client that announced both capabilities needs no projection", () => {
  const capabilities = ["constellation.navigator", "session.polaris-subagents"] as const;
  expect(triggerHostItemsFor(capabilities)).toBeNull();
  expect(triggerSessionItemsFor(capabilities)).toBeNull();
  expect(triggerTurnPageFor(capabilities)).toBeNull();
});

test("Navigator and Polaris Subagent triggers are independently negotiated", () => {
  const reported = TurnTrigger.cases.SubagentsReported.make({
    reports: [
      { sessionId: SessionId.make("sub"), turnId: TurnId.make("child-turn"), name: "neon" },
    ],
  });

  const navigatorOnly = triggerTurnPageFor(["constellation.navigator"])!;
  const subagentsOnly = triggerTurnPageFor(["session.polaris-subagents"])!;

  const page = new TurnPage({
    sequence: Sequence.make(7),
    hasMore: false,
    turns: [polaris.WatchTurn, reported].map(
      (trigger) => new TurnDetail({ turn: turn(trigger), items: [], subagents: [] })
    ),
  });

  expect(navigatorOnly(page).turns.map(({ turn }) => turn.trigger)).toEqual([
    polaris.WatchTurn,
    null,
  ]);
  expect(subagentsOnly(page).turns.map(({ turn }) => turn.trigger)).toEqual([null, reported]);
});

for (const [name, trigger] of Object.entries(polaris))
  test(`an older Client reads a ${name} Turn as one without a trigger, wherever a Turn is sent`, () => {
    const sent = turn(trigger);
    // The reason for the rewrite: unchanged, the old decoder refuses the Turn.
    expect(() => oldDecodes(sent)).toThrow();

    const started = envelope(DomainEvent.cases.TurnStarted.make({ turn: sent }));
    const ended = envelope(DomainEvent.cases.TurnEnded.make({ turn: sent }));
    const detail = new TurnDetail({ turn: sent, items: [], subagents: [] });

    const snapshot = SessionStreamItem.cases.Snapshot.make({
      sequence: Sequence.make(7),
      session: session(SessionId.make("s")),
      turns: [detail],
      pendingApprovals: [],
    });

    const host = triggerHostItemsFor([])!;
    const forSession = triggerSessionItemsFor([])!;
    const page = triggerTurnPageFor([])!;

    const turns = [
      host(HostStreamItem.cases.Event.make({ envelope: started })),
      forSession(SessionStreamItem.cases.Event.make({ envelope: started })),
      forSession(SessionStreamItem.cases.Event.make({ envelope: ended })),
    ].map((item) => {
      const event = "envelope" in item ? item.envelope.event : null;

      return event !== null &&
        (Predicate.isTagged(event, "TurnStarted") || Predicate.isTagged(event, "TurnEnded"))
        ? event.turn
        : null;
    });

    const fromSnapshot = forSession(snapshot);

    turns.push(
      "turns" in fromSnapshot ? fromSnapshot.turns[0]!.turn : null,
      page(new TurnPage({ turns: [detail], sequence: Sequence.make(7), hasMore: false })).turns[0]!
        .turn
    );

    expect(turns).toHaveLength(5);

    for (const received of turns) {
      expect(received?.trigger).toBeNull();
      expect(oldDecodes(received!)).toBeNull();
      expect(received?.prompt).toBe(sent.prompt);
    }
  });

test("an older Client still gets the Harness's own trigger", () => {
  const harness = turn(
    TurnTrigger.cases.BackgroundTasksReported.make({ tasks: [{ id: "b1", kind: "command" }] })
  );

  const item = SessionStreamItem.cases.Event.make({
    envelope: envelope(DomainEvent.cases.TurnStarted.make({ turn: harness })),
  });

  expect(triggerSessionItemsFor([])!(item)).toEqual(item);
});
