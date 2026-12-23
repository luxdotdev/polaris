import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  AgentSession,
  AutoArchiveSettings,
  Command,
  type ConstellationState,
  SessionId,
  SessionPlacement,
  Turn,
  TurnId,
  WorkspaceId,
} from "@polaris/protocol";
import { Clock, Duration, Effect, Fiber, Latch, Layer, Predicate, Queue } from "effect";
import type { SessionRecord } from "../store/model.ts";
import { EventStore } from "../store/EventStore.ts";
import { type ArchiveView, dueForArchive } from "./autoArchive.ts";
import { Engine } from "./Engine.ts";
import {
  cid,
  completesTurns,
  engineLayer,
  fakeRepo,
  type FakeDriver,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
} from "./testing.ts";

type Env = Engine | EventStore;

const DAY_MS = 24 * 60 * 60 * 1000;

const run = <A, E>(layer: Layer.Layer<Env>, program: Effect.Effect<A, E, Env>) =>
  Effect.runPromise(program.pipe(Effect.provide(layer)));

const dispatch = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ commandId: cid(), command, deviceLabel: "MacBook" })
  );

const IDLE_MS = 17;

const SWEEP_MS = 31;

/** Park each idle timeout and sweep tick until the test explicitly releases it. */
const controlledClock = () => {
  const live = Effect.runSync(Clock.Clock);
  const idle = Queue.unbounded<Latch.Latch>().pipe(Effect.runSync);
  const sweep = Queue.unbounded<Latch.Latch>().pipe(Effect.runSync);
  let millis = Date.UTC(2026, 0, 1);
  const now = () => millis;
  const nanos = () => BigInt(millis) * 1_000_000n;

  const pause = (queue: Queue.Queue<Latch.Latch>) =>
    Effect.gen(function* () {
      const gate = yield* Latch.make(false);
      yield* Queue.offer(queue, gate);
      yield* gate.await;
    });

  const clock: Clock.Clock = {
    currentTimeMillisUnsafe: now,
    currentTimeMillis: Effect.sync(now),
    currentTimeNanosUnsafe: nanos,
    currentTimeNanos: Effect.sync(nanos),
    monotonicTimeNanosUnsafe: nanos,
    monotonicTimeNanos: Effect.sync(nanos),
    sleep: (duration) => {
      const ms = Duration.toMillis(duration);

      if (ms === IDLE_MS) return pause(idle);

      if (ms === SWEEP_MS) return pause(sweep);

      return live.sleep(duration);
    },
  };

  return {
    clock,
    idle: Queue.take(idle),
    sweep: Queue.take(sweep),
    skip: (duration: Duration.Input) => void (millis += Duration.toMillis(duration)),
  };
};

type ControlledClock = ReturnType<typeof controlledClock>;

const archiveLayer = (driver: FakeDriver, time: ControlledClock, filename: string) =>
  engineLayer({
    filename,
    fakes: makeFakes(),
    drivers: [driver],
    idleTimeout: Duration.millis(IDLE_MS),
    autoArchiveSweepInterval: Duration.millis(SWEEP_MS),
  }).pipe(Layer.provide(Layer.succeed(Clock.Clock)(time.clock)));

const runAt = <A, E>(
  time: ControlledClock,
  layer: Layer.Layer<Env>,
  program: Effect.Effect<A, E, Env>
) => run(layer, program.pipe(Effect.provideService(Clock.Clock, time.clock)));

const state = (sessionId: SessionId) =>
  Effect.map(
    Effect.flatMap(EventStore, (store) => store.model),
    (model) => model.sessions.get(sessionId)?.session.state
  );

const registerWorkspace = Effect.gen(function* () {
  const repo = fakeRepo();
  yield* dispatch(Command.cases.RegisterWorkspace.make({ path: repo, name: null }));
  const model = yield* waitFor((m) => [...m.workspaces.values()].some((w) => w.path === repo));

  return [...model.workspaces.values()].find((w) => w.path === repo)!.id;
});

/** A session whose one Turn has ended and whose Harness has since stopped. */
const dormantSession = (time: ControlledClock, workspaceId: WorkspaceId, id: string) =>
  Effect.gen(function* () {
    const sessionId = SessionId.make(id);
    yield* dispatch(
      Command.cases.StartSession.make({
        sessionId,
        workspaceId,
        harness: "claude",
        placement: SessionPlacement.cases.InPlace.make({}),
        permissionMode: "supervised",
        model: null,
        effort: null,
        prompt: "Fix the flaky test",
        attachments: [],
      })
    );
    yield* (yield* time.idle).open;
    yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "dormant");

    return sessionId;
  });

test("a Dormant session is archived after 7 days without activity; pinned and recent ones stay", async () => {
  const time = controlledClock();
  await runAt(
    time,
    archiveLayer(
      makeFakeDriver("claude", { onTurn: completesTurns() }),
      time,
      join(tempDir(), "state.sqlite")
    ),
    Effect.gen(function* () {
      let sweep = yield* time.sweep;
      const workspace = yield* registerWorkspace;
      const old = yield* dormantSession(time, workspace, "s-old");
      const pinned = yield* dormantSession(time, workspace, "s-pinned");
      yield* dispatch(Command.cases.PinSession.make({ sessionId: pinned, pinned: true }));
      time.skip(Duration.days(6));
      const recent = yield* dormantSession(time, workspace, "s-recent");
      time.skip(DAY_MS - 1);
      yield* sweep.open;
      sweep = yield* time.sweep;
      expect(yield* state(old)).toBe("dormant");

      time.skip(1);
      yield* sweep.open;
      yield* time.sweep;
      expect(yield* state(old)).toBe("archived");
      expect(yield* state(pinned)).toBe("dormant");
      expect(yield* state(recent)).toBe("dormant");

      const store = yield* EventStore;

      const events = yield* store.readEvents({
        after: 0,
        upTo: (yield* store.model).sequence,
        sessionId: old,
      });

      const archived = events.findLast(
        (e) => Predicate.isTagged(e.event, "SessionStateChanged") && e.event.state === "archived"
      );

      expect(archived?.commandId).toStartWith("auto-archive:");
    })
  );
});

test("a shorter setting archives at once, and Never survives a restart", async () => {
  const filename = join(tempDir(), "state.sqlite");
  const time = controlledClock();

  await runAt(
    time,
    archiveLayer(makeFakeDriver("claude", { onTurn: completesTurns() }), time, filename),
    Effect.gen(function* () {
      const engine = yield* Engine;
      const sweep = yield* time.sweep;
      expect((yield* engine.autoArchiveSettings).afterDays).toBe(7);
      const workspace = yield* registerWorkspace;
      const short = yield* dormantSession(time, workspace, "s-short");
      time.skip(Duration.days(3));
      yield* sweep.open;
      yield* time.sweep;
      expect(yield* state(short)).toBe("dormant");

      yield* engine.setAutoArchiveSettings(AutoArchiveSettings.make({ afterDays: 1 }));
      yield* waitFor((m) => m.sessions.get(short)?.session.state === "archived");

      yield* dormantSession(time, workspace, "s-kept");
      yield* engine.setAutoArchiveSettings(AutoArchiveSettings.make({ afterDays: null }));
    })
  );

  time.skip(Duration.days(30));
  await runAt(
    time,
    archiveLayer(makeFakeDriver("claude"), time, filename),
    Effect.gen(function* () {
      expect((yield* (yield* Engine).autoArchiveSettings).afterDays).toBeNull();
      yield* time.sweep;
      expect(yield* state(SessionId.make("s-kept"))).toBe("dormant");
    })
  );
});

test("a follower sweeps with the session sweep: once on follow, on the timer, and on a settings change", async () => {
  const time = controlledClock();
  await runAt(
    time,
    archiveLayer(makeFakeDriver("claude"), time, join(tempDir(), "state.sqlite")),
    Effect.scoped(
      Effect.gen(function* () {
        const engine = yield* Engine;
        const sweep = yield* time.sweep;

        const seen = yield* Queue.unbounded<{
          afterDays: number | null;
          fiber: Fiber.Fiber<unknown, unknown>;
        }>();

        const observe = Effect.gen(function* () {
          const { afterDays, fiber } = yield* Queue.take(seen);
          yield* Fiber.await(fiber);

          return afterDays;
        });

        yield* engine.followAutoArchive((settings) =>
          Effect.withFiber((fiber) =>
            Effect.asVoid(Queue.offer(seen, { afterDays: settings.afterDays, fiber }))
          )
        );
        expect(yield* observe).toBe(7);

        yield* sweep.open;
        expect(yield* observe).toBe(7);
        yield* time.sweep;

        yield* engine.setAutoArchiveSettings(AutoArchiveSettings.make({ afterDays: null }));
        expect(yield* observe).toBeNull();
      })
    )
  );
});

test("a follower that never finishes runs once and holds up no session archive, on the timer or a settings change", async () => {
  const time = controlledClock();
  let starts = 0;

  await runAt(
    time,
    archiveLayer(
      makeFakeDriver("claude", { onTurn: completesTurns() }),
      time,
      join(tempDir(), "state.sqlite")
    ),
    Effect.scoped(
      Effect.gen(function* () {
        const engine = yield* Engine;
        const sweep = yield* time.sweep;
        yield* engine.followAutoArchive(() => {
          starts++;

          return Effect.never;
        });
        const workspace = yield* registerWorkspace;
        const old = yield* dormantSession(time, workspace, "s-timer");
        time.skip(Duration.days(8));
        yield* sweep.open;
        yield* time.sweep;
        expect(yield* state(old)).toBe("archived");

        const short = yield* dormantSession(time, workspace, "s-setting");
        time.skip(Duration.days(2));
        yield* engine.setAutoArchiveSettings(AutoArchiveSettings.make({ afterDays: 1 }));
        yield* waitFor((m) => m.sessions.get(short)?.session.state === "archived");
        expect(starts).toBe(1);
      })
    )
  );
});

const record = (id: string, patch: Partial<AgentSession> = {}): SessionRecord => ({
  session: AgentSession.make({
    id: SessionId.make(id),
    workspaceId: WorkspaceId.make("w"),
    harness: "claude",
    title: id,
    cwd: "/repo",
    worktreeId: null,
    state: "dormant",
    permissionMode: "supervised",
    model: null,
    effort: null,
    parentSessionId: null,
    forkedFromTurnId: null,
    harnessCursor: null,
    turnCount: 1,
    contextUsage: null,
    lastError: null,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
    ...patch,
  }),
  titleLocked: false,
  turns: [],
  pending: new Map(),
  subagents: new Map(),
});

/** A Dormant session whose last Turn was never ended, as a crash can leave one. */
const stuck = (id: string): SessionRecord => ({
  ...record(id),
  turns: [
    Turn.make({
      id: TurnId.make(`${id}-turn`),
      sessionId: SessionId.make(id),
      index: 0,
      prompt: "Fix the flaky test",
      attachments: [],
      model: null,
      effort: null,
      status: "working",
      checkpointBefore: null,
      checkpointAfter: null,
      startedAt: new Date(0).toISOString(),
      endedAt: null,
    }),
  ],
});

const constellation = (state: ConstellationState, lead: string, worker: string) => ({
  graph: {
    state,
    leadSessionId: SessionId.make(lead),
    attempts: [{ sessionId: SessionId.make(worker) }],
  },
});

test("sessions a Constellation still needs, Reviewer sessions and a stuck Turn are never auto-archived", () => {
  const sessions = [
    record("lead"),
    record("worker"),
    record("done-lead"),
    record("done-worker"),
    record("reviewer", { origin: "reviewer" }),
    record("idle", { state: "idle" }),
    record("plain"),
    stuck("stuck"),
    record("fresh", { updatedAt: new Date(2 * DAY_MS).toISOString() }),
  ];

  const model: ArchiveView = {
    sessions: new Map(sessions.map((r) => [r.session.id, r])),
    constellations: new Map([
      ["open", constellation("running", "lead", "worker")],
      ["done", constellation("completed", "done-lead", "done-worker")],
    ]),
  };

  const due = dueForArchive(model, AutoArchiveSettings.make({ afterDays: 7 }), 8 * DAY_MS);
  expect(due.map((r): string => r.session.id)).toEqual(["done-lead", "done-worker", "plain"]);
});
