/** `watchSelectedBooks`: which Constellation events reach the feed (ADR 0146). */
import { expect, test } from "bun:test";
import {
  Constellation,
  ConstellationId,
  ConstellationSettings,
  CountSource,
  DomainEvent,
  ExitCondition,
  HostId,
  Task,
  TaskId,
  VulnerabilityCheckout,
  VulnerabilityFeedItem,
  type WorkspaceId,
} from "@polaris/protocol";
import { Effect, Fiber, type Scope, Stream } from "effect";
import { EventStore } from "../store/EventStore.ts";
import { AT, AWAY, FINDER, HOME, layerAt, OUTSIDER, seed, start } from "./service.testing.ts";
import type { Vulnerabilities } from "./service.ts";
import { watchSelectedBooks } from "./watchSelected.ts";

const ALL = VulnerabilityCheckout.cases.All.make({});

const commit = (events: ReadonlyArray<DomainEvent>) =>
  EventStore.use((store) =>
    store.commit({ commandId: null, decide: () => Effect.succeed(events) })
  );

const started = (id: string, workspaceId: WorkspaceId) =>
  DomainEvent.cases.ConstellationStarted.make({
    constellationId: ConstellationId.make(id),
    revision: 1,
    constellation: new Constellation({
      id: ConstellationId.make(id),
      workspaceId,
      hostId: HostId.make("host-local"),
      leadSessionId: workspaceId === HOME ? FINDER : OUTSIDER,
      name: id,
      state: "running",
      revision: 1,
      settings: new ConstellationSettings({}),
      tasks: [],
      attempts: [],
      pendingNotifications: [],
      loops: [],
      createdAt: AT,
      updatedAt: AT,
    }),
  });

const loopTask = (id: string) =>
  new Task({
    id: TaskId.make(id),
    title: "Sweep until clean",
    kind: "task",
    deps: [],
    area: ["src"],
    brief: "",
    criteria: [],
    parent: null,
    loop: {
      until: ExitCondition.cases.Count.make({
        of: CountSource.cases.OpenVulnerabilities.make({ severity: "medium" }),
        atMost: 0,
      }),
      cap: 3,
    },
    sweep: null,
    revision: 1,
    canceled: false,
    round: null,
  });

const accepted = (constellation: string, task: string) =>
  DomainEvent.cases.ProposalAccepted.make({
    constellationId: ConstellationId.make(constellation),
    revision: 2,
    proposalId: "p-1",
    task: loopTask(task),
  });

/** Waits until the watch has subscribed, so the commits after it reach the feed. */
const subscribed = (before: number) =>
  EventStore.use((store) =>
    store.subscriberCount.pipe(Effect.repeat({ until: (count) => count > before }), Effect.asVoid)
  );

const run = <A, E>(program: Effect.Effect<A, E, EventStore | Vulnerabilities | Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(program).pipe(Effect.provide(layerAt(":memory:"))));

test("R1 finding 6: a proposal accepted as a Loop Task reaches the watch as a Changed Loop listing", () =>
  run(
    Effect.gen(function* () {
      yield* seed;
      yield* commit([started("c-home", HOME)]);
      const store = yield* EventStore;
      const before = yield* store.subscriberCount;

      const feed = yield* watchSelectedBooks(store, HOME, ALL).pipe(
        Stream.take(2),
        Stream.runCollect,
        Effect.forkScoped
      );

      yield* subscribed(before);
      yield* commit([accepted("c-home", "L1")]);
      const [, second] = yield* Fiber.join(feed);

      expect(
        VulnerabilityFeedItem.guards.Changed(second!)
          ? second.books?.loops.map((loop) => String(loop.taskId))
          : null
      ).toEqual(["L1"]);
    })
  ));

test("R1 finding 9: another Workspace's Constellation events do not wake the watch", () =>
  run(
    Effect.gen(function* () {
      yield* seed;
      yield* commit([started("c-away", AWAY)]);
      const store = yield* EventStore;
      let reads = 0;

      const counted = {
        ...store,
        model: Effect.tap(
          store.model,
          Effect.sync(() => {
            reads += 1;
          })
        ),
      };

      const before = yield* store.subscriberCount;

      const feed = yield* watchSelectedBooks(counted, HOME, ALL).pipe(
        Stream.takeUntil(
          (item) => VulnerabilityFeedItem.guards.Changed(item) && item.sweeps.length > 0
        ),
        Stream.runCollect,
        Effect.forkScoped
      );

      yield* subscribed(before);
      yield* commit([accepted("c-away", "L-away")]);
      yield* commit([started("c-away-2", AWAY)]);
      // Time for a woken watch to read the model before the HOME Sweep is committed.
      yield* Effect.sleep("50 millis");
      yield* start(FINDER);
      yield* Fiber.join(feed);

      // The opening read and the Sweep in HOME; the two AWAY events never woke it.
      expect(reads).toBe(2);
    })
  ));
