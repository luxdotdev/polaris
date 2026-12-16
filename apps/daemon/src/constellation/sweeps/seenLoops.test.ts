import { describe, expect, test } from "bun:test";
import {
  ConstellationEvent,
  ConstellationId,
  ConstellationStreamItem,
  DomainEvent,
  ExitCondition,
  type Loop,
  LoopReading,
  Sequence,
  type SessionId,
  TaskDefinition,
  TaskSweep,
  WorkspaceId,
} from "@polaris/protocol";
import { Effect, Layer, Predicate, Stream } from "effect";
import type { ConstellationBinding } from "../../engine/constellation.inputs.ts";
import { AT, apply, CID, HOST, LEAD, WS } from "../../engine/constellation.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { session as fixtureSession } from "../delivery/testing.ts";
import { firstRound } from "../loop/loop.testing.ts";
import { loopOf } from "../loop/model.ts";
import { ConstellationOwner, ConstellationRuntime } from "../runtime.ts";
import { Constellations } from "../service.ts";
import { FAILED, L, loopedReview } from "./loop.testing.ts";
import { seenLoopEvent } from "./seenLoops.ts";
import { seenRecord } from "./seenRecord.ts";
import { addTask, graphsOf, ONE, SR, SR1, SR2, TWO, withAccepted } from "./testing.ts";
import { pairingVisibility } from "./visibility.ts";

const seenBy = (record: ConstellationRecord, session: SessionId | null) =>
  pairingVisibility(graphsOf(record), session);

const worker = (sessionId: SessionId): ConstellationBinding => ({ kind: "session", sessionId });

type Read = readonly [round: number, reading: LoopReading | null, met: boolean | null];

/** What `loop` shows of its Rounds' checks: each Round's reading and verdict. */
const readings = (loop: Loop | undefined): ReadonlyArray<Read> =>
  (loop?.rounds ?? []).map((round) => [round.round, round.reading, round.met]);

const READ = LoopReading.cases.Checks.make({
  claims: 2,
  checks: 1,
  failed: [`SR-2: ${FAILED}`],
});

/** Round 1 read and unmet, Round 2 open: what the Lead and the user are given. */
const FULL: ReadonlyArray<Read> = [
  [1, READ, false],
  [2, null, null],
];

/** The same Rounds with nothing of their checks: what a pair's worker is given. */
const HELD: ReadonlyArray<Read> = [
  [1, null, null],
  [2, null, null],
];

const layer = Constellations.layer.pipe(
  Layer.provideMerge(EventStore.layerSqlite(":memory:")),
  Layer.provide(Layer.succeed(ConstellationOwner)(HOST)),
  Layer.provide(
    Layer.succeed(ConstellationRuntime)({
      prepare: () =>
        Effect.succeed({
          attempts: [],
          newLeadSessionId: null,
          claimProbe: null,
          recordedChecks: [],
        }),
      afterCommit: () => Effect.void,
      resumeWorking: () => Effect.void,
    })
  )
);

/** Runs `effect` over a store holding the looped review, as the Daemon would serve it. */
const served = <A, E>(effect: Effect.Effect<A, E, EventStore | Constellations>) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* EventStore;

      yield* store.commit({
        commandId: null,
        decide: () =>
          Effect.succeed([
            ...[LEAD, ONE, TWO].map((id) =>
              DomainEvent.cases.SessionCreated.make({ session: fixtureSession(id) })
            ),
            ...loopedReview().events,
          ]),
      });

      return yield* effect;
    }).pipe(Effect.provide(layer))
  );

describe("the Loop a pair's worker reads", () => {
  test("the fixture: Round 1 read SR-2's failed check and Round 2 runs both pairs again", () => {
    const { record } = loopedReview();

    expect(loopOf(record.graph, L)).toMatchObject({ round: 2, status: "running" });
    expect(readings(loopOf(record.graph, L))).toEqual(FULL);
  });

  test("its status names the Loop and its Round, and holds what the Loop read", async () => {
    const { mine, leads } = await served(
      Effect.gen(function* () {
        const constellations = yield* Constellations;

        return {
          mine: yield* constellations.status(worker(ONE), CID, true),
          leads: yield* constellations.status(worker(LEAD), CID, true),
        };
      })
    );

    expect(leads.summary).toContain(`Round 1 read: 1 of 1 check failed ("SR-2: ${FAILED}")`);
    expect(readings(loopOf(leads.constellation!, L))).toEqual(FULL);

    expect(mine.summary).toContain(
      "Loop · round 2 of 3 · until every check on the round's claims passes"
    );
    expect(mine.summary).toContain(
      "Its readings are held from you until your paired Sweeps settle."
    );
    expect(mine.summary).not.toContain(FAILED);
    expect(readings(loopOf(mine.constellation!, L))).toEqual(HELD);

    // Nor what the reading came from: its sibling's failed check, which the Lead is given.
    const failed = (graph: typeof mine.constellation) =>
      graph?.attempts.flatMap((attempt) => attempt.failedChecks);

    expect(failed(leads.constellation)).toEqual([FAILED]);
    expect(failed(mine.constellation)).toEqual([]);
    expect(JSON.stringify(mine.constellation)).not.toContain(FAILED);
  });

  test("its list of changes has the Round it is in and not the check before it", async () => {
    const changes = (binding: ConstellationBinding) =>
      Effect.gen(function* () {
        const constellations = yield* Constellations;
        const { summary } = yield* constellations.status(binding, CID, false, { since: 0 });

        return summary.split("\n").filter((line) => line.includes("· L: "));
      });

    const { mine, leads } = await served(
      Effect.all({ mine: changes(worker(TWO)), leads: changes(worker(LEAD)) })
    );

    expect(leads.map((line) => line.split(" · L: ")[1])).toEqual([
      `round 1 checked · 1 of 1 check failed ("SR-2: ${FAILED}").`,
      "round 2 started.",
    ]);
    expect(mine.map((line) => line.split(" · L: ")[1])).toEqual(["round 2 started."]);
  });

  test("its stream is sent the Loop without its readings, in a snapshot and a replay", async () => {
    const head = (binding: ConstellationBinding, after: Sequence | null) =>
      Effect.gen(function* () {
        const constellations = yield* Constellations;

        const items = yield* constellations.subscribe(binding, CID, after).pipe(
          Stream.takeUntil((item) => ConstellationStreamItem.guards.Synchronized(item)),
          Stream.runCollect
        );

        return {
          snapshots: [...items].flatMap((item) =>
            ConstellationStreamItem.guards.Snapshot(item)
              ? [readings(loopOf(item.constellation, L))]
              : []
          ),
          loopEvents: [...items].flatMap((item) =>
            ConstellationStreamItem.guards.Event(item) &&
            (Predicate.isTagged(item.envelope.event, "LoopChecked") ||
              Predicate.isTagged(item.envelope.event, "LoopRoundStarted"))
              ? [item.envelope.event._tag]
              : []
          ),
        };
      });

    const sent = await served(
      Effect.all({
        snapshot: head(worker(ONE), null),
        replay: head(worker(ONE), Sequence.make(0)),
        userSnapshot: head({ kind: "user" }, null),
        userReplay: head({ kind: "user" }, Sequence.make(0)),
      })
    );

    expect(sent.snapshot.snapshots).toEqual([HELD]);
    expect(sent.replay.loopEvents).toEqual(["LoopRoundStarted"]);
    // The user, and so the Desktop App, is sent every reading.
    expect(sent.userSnapshot.snapshots).toEqual([FULL]);
    expect(sent.userReplay.loopEvents).toEqual(["LoopChecked", "LoopRoundStarted"]);
  });

  test("the Lead's reason for ending or handing up the Loop is held with the readings", () => {
    const { record } = loopedReview();
    const fields = { constellationId: CID, revision: 9, taskId: L, round: 2, at: AT };

    const events = [
      ConstellationEvent.cases.LoopEnded.make({
        ...fields,
        reason: `SR-2 still fails ${FAILED}`,
        by: "lead",
        actor: null,
      }),
      ConstellationEvent.cases.LoopHandedUp.make({ ...fields, reason: `${FAILED} again` }),
    ];

    const reasons = (session: SessionId) =>
      events.map((event) => {
        const seen = seenLoopEvent(seenBy(record, session), record.graph, event);

        return seen !== null && "reason" in seen ? seen.reason : "not sent";
      });

    expect(reasons(ONE)).toEqual([null, null]);
    expect(reasons(LEAD)).toEqual([`SR-2 still fails ${FAILED}`, `${FAILED} again`]);
  });

  test("everything is there again once both pairs are accepted in the Round", () => {
    const { record } = loopedReview();
    const settled = withAccepted(record, [SR1, SR2]);
    const loop = loopOf(seenRecord(seenBy(settled, ONE), settled).graph, L);

    expect(readings(loop)).toEqual(FULL);
  });
});

describe("which Loops' readings the rule holds", () => {
  const OTHER = ConstellationId.make("c2");

  const held = (graph: { id: ConstellationId; workspaceId: WorkspaceId }, counted: boolean) =>
    seenBy(loopedReview().record, ONE).hidesLoopReadings(graph, counted);

  test("every Loop of the Constellation the pair sweeps in", () => {
    expect(held({ id: CID, workspaceId: WS }, false)).toBe(true);
  });

  test("elsewhere, only a count of the Vulnerabilities its sibling pairs record into", () => {
    expect(held({ id: OTHER, workspaceId: WS }, true)).toBe(true);
    expect(held({ id: OTHER, workspaceId: WS }, false)).toBe(false);
    expect(held({ id: OTHER, workspaceId: WorkspaceId.make("elsewhere") }, true)).toBe(false);
  });

  test("none for the Lead, the user or a session that is no pair", () => {
    const { record } = loopedReview();

    for (const session of [LEAD, null])
      expect(seenBy(record, session).hidesLoopReadings({ id: CID, workspaceId: WS }, true)).toBe(
        false
      );
    expect(seenRecord(seenBy(record, LEAD), record)).toBe(record);
  });
});

test("a review Task mapped as a Round's fix Task gives its pairs' worker Tasks that Round", () => {
  // Loop L's Round 1 has begun: what is mapped under it now belongs to Round 1 only.
  const { record } = firstRound(ExitCondition.cases.Command.make({ command: "bun run lint" }));

  const mapped = apply(
    record,
    addTask(
      new TaskDefinition({
        id: SR,
        title: "Security review",
        brief: "Cover every route.",
        kind: "task",
        parent: L,
        sweep: TaskSweep.cases.Paired.make({
          scope: "apps/api",
          pairs: [
            { harness: "codex", model: "gpt-6-sol", daybreak: true },
            { harness: "claude", model: "claude-mythos-5-2" },
          ],
        }),
      })
    )
  );

  const rounds = Object.fromEntries(mapped.graph.tasks.map((task) => [task.id, task.round]));

  expect(rounds).toEqual({ L: null, C1: null, SR: 1, "SR-1": 1, "SR-2": 1 });
});
