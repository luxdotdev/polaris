import { expect, test } from "bun:test";
import {
  AgentSession,
  CommandId,
  CountSource,
  DomainEvent,
  ExitCondition,
  type Severity,
  SessionId,
  Vulnerability,
  VulnerabilityEvidence,
  Workspace,
  WorkspaceId,
  WorktreeId,
} from "@polaris/protocol";
import { Effect, Fiber, Layer, Option, Predicate, Ref, References, Stream } from "effect";
import { TestClock } from "effect/testing";
import { A, B, CID, HOST, LEAD, WS } from "../../engine/constellation.testing.ts";
import { worktreeIdFor } from "../../engine/decider.ts";
import { EventStore } from "../../store/EventStore.ts";
import { patchVulnerability } from "../../store/vulnerabilities.ts";
import { VulnerabilityCommand } from "../../vulnerabilities/commands.ts";
import { draft, USER, v } from "../../vulnerabilities/decider.testing.ts";
import { fingerprintsOf } from "../../vulnerabilities/fingerprint.ts";
import { as, fix, fixtureSession, start } from "../../vulnerabilities/service.testing.ts";
import { Vulnerabilities } from "../../vulnerabilities/service.ts";
import { ConstellationOwner } from "../runtime.ts";
import { ConstellationWorktrees } from "../worktrees.ts";
import { loopChecksLayer } from "./host.ts";
import { firstRound, L } from "./loop.testing.ts";
import { loopOf } from "./model.ts";
import { LoopRunner, loopRunnerLayer } from "./runner.ts";

const AWAY = WorkspaceId.make("ws-away");

const OUTSIDER = SessionId.make("outsider");

const OTHER_TREE = SessionId.make("other-worktree");

const AT = "2026-12-04T10:00:00.000Z";

const workspace = (id: WorkspaceId) =>
  new Workspace({
    id,
    path: `/code/${id}`,
    name: id,
    isGitRepo: false,
    worktreeRoot: `/code/${id}.worktrees`,
    hidden: false,
    registeredAt: AT,
  });

const outsider = new AgentSession({
  id: OUTSIDER,
  workspaceId: AWAY,
  harness: "codex",
  title: OUTSIDER,
  cwd: `/code/${AWAY}`,
  worktreeId: null,
  state: "idle",
  permissionMode: "supervised",
  model: "gpt-6.1-sol",
  effort: null,
  parentSessionId: null,
  forkedFromTurnId: null,
  harnessCursor: null,
  turnCount: 0,
  contextUsage: null,
  lastError: null,
  createdAt: AT,
  updatedAt: AT,
});

const sqlite = EventStore.layerSqlite(":memory:");

/** The Host's own checks over a real store: a count needs no checkout. */
const countWorld = (store = sqlite) =>
  loopRunnerLayer.pipe(
    Layer.provide(loopChecksLayer),
    Layer.provide(Layer.mock(ConstellationWorktrees)({})),
    Layer.provide(Layer.succeed(ConstellationOwner)(HOST)),
    Layer.provideMerge(Layer.provideMerge(Vulnerabilities.layer, store))
  );

const world = countWorld();

const noHigh = ExitCondition.cases.Count.make({
  of: CountSource.cases.OpenVulnerabilities.make({ severity: "high" }),
  atMost: 0,
});

/** Two Workspaces with a session each, and a count Loop in WS whose first Round is complete. */
const seedWith = Effect.fnUntraced(function* (reviews?: Parameters<typeof firstRound>[2]) {
  const store = yield* EventStore;

  yield* store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.WorkspaceRegistered.make({ workspace: workspace(WS) }),
        DomainEvent.cases.WorkspaceRegistered.make({ workspace: workspace(AWAY) }),
        DomainEvent.cases.SessionCreated.make({
          session: fixtureSession(LEAD, WS, "codex", "gpt-6.1-sol"),
        }),
        DomainEvent.cases.SessionCreated.make({ session: outsider }),
        DomainEvent.cases.SessionCreated.make({
          session: fixtureSession(OTHER_TREE, WS, "codex", null, {
            cwd: `/code/${WS}.worktrees/other`,
            worktreeId: WorktreeId.make("other"),
          }),
        }),
        ...firstRound(noHigh, [], reviews).events,
      ]),
  });
});

const seed = seedWith();

const record = (sessionId: SessionId, title: string, severity: Severity) => {
  const recorded = draft(title, severity, `src/${title}.ts`);

  return as(
    sessionId,
    VulnerabilityCommand.Record({
      draft: recorded,
      fingerprints: fingerprintsOf(recorded, null),
      known: null,
    })
  );
};

const loop = Effect.gen(function* () {
  return loopOf((yield* (yield* EventStore).model).constellations.get(CID)!.graph, L)!;
});

const checked = Effect.gen(function* () {
  const store = yield* EventStore;
  const events = yield* store.subscribe({ includeConstellation: true });

  yield* (yield* LoopRunner).refresh(CID);

  const event = yield* events.pipe(
    Stream.filter((item) => {
      if (!Predicate.isTagged(item, "Event")) return false;
      const { event } = item.envelope;

      return (
        Predicate.isTagged(event, "LoopChecked") &&
        event.constellationId === CID &&
        event.taskId === L &&
        event.round === 1
      );
    }),
    Stream.runHead
  );

  if (Option.isNone(event)) return yield* Effect.die("Store feed closed before LoopChecked");

  // The Store publishes after the whole transaction, including the exit or next Round.
  return yield* loop;
});

test("a count Loop reads its checkout’s open Vulnerabilities at or above the Severity", async () => {
  const after = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed;
        yield* start(LEAD);
        yield* start(OUTSIDER);
        yield* start(OTHER_TREE);
        yield* record(LEAD, "injection", "critical");
        yield* record(LEAD, "traversal", "high");
        yield* record(LEAD, "verbose-errors", "medium");
        // A recorded fix is a claim no later Sweep has confirmed: the Vulnerability stays open.
        yield* fix(LEAD, v(2));
        // Another Workspace's Vulnerability is not this Loop's to count.
        yield* record(OUTSIDER, "elsewhere", "critical");
        yield* record(OTHER_TREE, "unrelated checkout", "critical");

        return yield* checked;
      }).pipe(Effect.provide(world))
    )
  );

  expect(after.rounds[0]).toMatchObject({
    reading: {
      count: 2,
      breakdown: [
        { severity: "critical", count: 1 },
        { severity: "high", count: 1 },
      ],
      summary: null,
    },
    met: false,
  });
  expect(after).toMatchObject({ status: "running", round: 2 });
});

test.each([
  ["working", "before"],
  ["accepted", "before"],
  // V-106: the worker was resumed, or removed under it.
  ["working", "after"],
  ["accepted", "after"],
] as const)(
  "an unpaired Sweep started while %s, %s its Worktree is removed, counts in its Loop",
  (state, when) =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* TestClock.setTime(Date.parse(AT));
          const { record: fixture, events } = firstRound(noHigh);
          const attempt = fixture.graph.attempts[0]!;
          const worktreeId = worktreeIdFor(attempt.worktree);
          const store = yield* EventStore;
          const claim = events.findIndex((event) => Predicate.isTagged(event, "AttemptClaimed"));
          const beforeSweep = state === "working" ? claim : events.length;

          const commit = (events: ReadonlyArray<DomainEvent>) =>
            store.commit({ commandId: null, decide: () => Effect.succeed(events) });

          yield* commit([
            DomainEvent.cases.WorkspaceRegistered.make({ workspace: workspace(WS) }),
            DomainEvent.cases.SessionCreated.make({
              session: fixtureSession(attempt.sessionId, WS, "codex", null, {
                cwd: attempt.worktree,
                worktreeId,
              }),
            }),
            ...events.slice(0, beforeSweep),
          ]);

          expect((yield* store.model).constellations.get(CID)?.graph.attempts[0]?.state).toBe(
            state
          );

          const remove = TestClock.adjust("1 second").pipe(
            Effect.andThen(
              commit([DomainEvent.cases.WorktreeRemoved.make({ workspaceId: WS, worktreeId })])
            )
          );

          if (when === "after") yield* remove;
          yield* start(attempt.sessionId);
          yield* record(attempt.sessionId, "Worktree finding", "high");

          if (state === "working") yield* commit(events.slice(beforeSweep));

          if (when === "before") yield* remove;

          const after = yield* checked;

          expect(after.rounds[0]).toMatchObject({ reading: { count: 1 }, met: false });
        }).pipe(Effect.provide(world), Effect.provide(TestClock.layer()))
      )
    )
);

test("a label with no verified review base cannot make a count Loop exit", async () => {
  const after = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed;
        yield* start(LEAD);
        yield* record(LEAD, "injection", "high");
        yield* record(LEAD, "verbose-errors", "low");
        // The user's dismissal closes it; what is left open is below the Severity.
        yield* (yield* Vulnerabilities).command({
          workspaceId: WS,
          caller: USER,
          commandId: CommandId.make("dismiss"),
          command: VulnerabilityCommand.Dismiss({
            vulnerabilityId: v(1),
            reason: "false-positive",
            note: null,
          }),
        });

        const store = yield* EventStore;

        yield* store.commit({
          commandId: null,
          decide: (model) => {
            const first = model.vulnerabilities?.get(WS)?.vulnerabilities.get(v(1));

            if (first === undefined) return Effect.die("Missing seeded Vulnerability");

            return Effect.succeed([
              DomainEvent.cases.VulnerabilityRecorded.make({
                vulnerability: patchVulnerability(first, {
                  id: v(3),
                  preExisting: true,
                  status: "open",
                  dismissal: null,
                }),
              }),
            ]);
          },
        });

        return yield* checked;
      }).pipe(Effect.provide(world))
    )
  );

  expect(after.rounds[0]).toMatchObject({
    reading: { count: 1, remaining: [{ id: v(2), severity: "low" }] },
    met: false,
  });
  expect(after).toMatchObject({ status: "running", round: 2 });
});

test("a Workspace with no Vulnerability recorded counts none, and the Loop exits", async () => {
  const after = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed;

        return yield* checked;
      }).pipe(Effect.provide(world))
    )
  );

  expect(after.rounds[0]?.reading).toMatchObject({ count: 0, summary: null });
  expect(after.status).toBe("exited");
});

const BASE = "a".repeat(40);

const HEAD = "b".repeat(40);

const fullReview = { taskId: A, base: BASE, head: HEAD };

test.each([
  { label: "one accepted head", reviews: [fullReview], expected: HEAD },
  {
    label: "a legacy short head",
    reviews: [{ ...fullReview, head: HEAD.slice(0, 8) }],
    expected: null,
  },
  {
    label: "different accepted heads from a shared base",
    reviews: [fullReview, { taskId: B, base: BASE, head: "c".repeat(40) }],
    expected: null,
  },
])("a Count journals its review basis with $label", async ({ reviews, expected }) => {
  const event = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seedWith(reviews);
        yield* checked;
        const store = yield* EventStore;

        const history = yield* store.readConstellationEvents({
          constellationId: CID,
          after: 0,
          upTo: (yield* store.model).sequence,
        });

        return history.find(({ event }) => Predicate.isTagged(event, "LoopChecked"))?.event;
      }).pipe(Effect.provide(world))
    )
  );

  expect(event).toMatchObject({ basis: { head: expected }, reading: { count: 0 } });
});

const syntheticRecord = DomainEvent.cases.VulnerabilityRecorded.make({
  vulnerability: new Vulnerability({
    id: v(1),
    workspaceId: WS,
    title: "Synthetic record",
    severity: "high",
    locations: [],
    description: "A placeholder for the Store ordering test.",
    attackScenario: "No scenario; synthetic data only.",
    suggestedFix: null,
    evidence: VulnerabilityEvidence.cases.Reasoned.make({}),
    cwe: null,
    status: "open",
    dismissal: null,
    proposedDismissal: null,
    fingerprints: [],
    credits: [],
    fixes: [],
    fixedBy: null,
    links: [],
    mergedInto: null,
    merged: [],
    recordedAt: AT,
    updatedAt: AT,
  }),
});

/** Once armed, queue the record just ahead of the runner's next commit in one real batch. */
const queueRecordBeforeCount = (armed: Ref.Ref<boolean>) =>
  Layer.effect(
    EventStore,
    Effect.gen(function* () {
      const store = yield* EventStore;

      return EventStore.of({
        ...store,
        commit: (options) =>
          Effect.gen(function* () {
            if (!(yield* Ref.getAndSet(armed, false))) return yield* store.commit(options);

            const [recorded, checked] = yield* Effect.gen(function* () {
              // Each commit enqueues synchronously before awaiting its receipt.
              // Run both enqueue prefixes in order before the Store's drain microtask.
              const launch = Effect.forkChild({ startImmediately: true });

              const recorded = yield* launch(
                store.commit({ commandId: null, decide: () => Effect.succeed([syntheticRecord]) })
              );

              const checked = yield* launch(
                store.commit({
                  ...options,
                  decide: (model, ...args) =>
                    Effect.gen(function* () {
                      expect(model.vulnerabilities?.get(WS)?.vulnerabilities.has(v(1))).toBe(true);
                      expect((yield* store.model).vulnerabilities?.get(WS)).toBeUndefined();

                      return yield* options.decide(model, ...args);
                    }),
                })
              );

              return [recorded, checked] as const;
            }).pipe(Effect.provideService(References.PreventSchedulerYield, true));

            yield* Fiber.join(recorded);

            return yield* Fiber.join(checked);
          }),
      });
    })
  ).pipe(Layer.provide(sqlite));

test("a Count retries when an earlier write in its SQLite batch changes the Workspace book", async () => {
  const armed = Ref.makeUnsafe(false);

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed;
        yield* Ref.set(armed, true);
        const after = yield* checked;

        expect(after.rounds[0]).toMatchObject({ reading: { count: 1 }, met: false });
        expect(after).toMatchObject({ status: "running", round: 2 });

        const store = yield* EventStore;

        const history = yield* store.readConstellationEvents({
          constellationId: CID,
          after: 0,
          upTo: (yield* store.model).sequence,
        });

        expect(
          history.filter(({ event }) => Predicate.isTagged(event, "LoopChecked"))
        ).toHaveLength(1);
        expect(history.some(({ event }) => Predicate.isTagged(event, "LoopExited"))).toBe(false);
      }).pipe(Effect.provide(countWorld(queueRecordBeforeCount(armed))))
    )
  );
});
