import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import {
  AttemptId,
  BackgroundTask,
  CommandId,
  SetConstellationStateAction,
} from "@polaris/protocol";
import { Effect, Exit, Predicate, type Fiber } from "effect";
import { TestClock } from "effect/testing";
import { A, C, CID, HOST } from "../../engine/constellation.testing.ts";
import { recoverSession } from "../../engine/recovery.constellation.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { observeWorkerHost, recoverAttempt } from "../recovery.ts";
import { ConstellationOwner } from "../runtime.ts";
import { Constellations } from "../service.ts";
import { ConstellationDelivery } from "./index.ts";
import { WAIT_CEILING_MS, WAIT_GRACE_MS } from "../waiting.ts";
import { LEASE_MS } from "./lease.ts";
import { WORKER, awaitDelivery, finishObserved, setup, signal, wait } from "./testing.ts";
import { T0, iso, startClock, turnAt, workerClockWorld } from "./workerClock.testing.ts";

const SCRIPT = new BackgroundTask({ id: "bash-1", kind: "command", description: "bench.sh" });

const ATTEMPT = AttemptId.make("a1");

const STOPPED_AT = T0 + 2;

const DIGEST_MS = 2_000;

const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) removeTempDir(dir);
});

const graph = Effect.fnUntraced(function* () {
  return (yield* (yield* EventStore).model).constellations.get(CID)!;
});

const attempt = Effect.map(graph(), (r) => r.graph.attempts.find((a) => a.id === ATTEMPT)!);

const until = Effect.fnUntraced(function* (
  ok: (record: Effect.Success<ReturnType<typeof graph>>) => boolean
) {
  const store = yield* EventStore;
  yield* wait(() => graph().pipe(Effect.map(ok), Effect.provideService(EventStore, store)));
});

const lostSoon = () =>
  until((r) => r.graph.attempts.find((a) => a.id === ATTEMPT)?.state === "lost");

const delivered = () => until((r) => r.graph.pendingNotifications.length === 0);

const assertCancelled = (fiber: Fiber.Fiber<void>) => {
  const exit = fiber.pollUnsafe();
  expect(exit !== undefined && Exit.hasInterrupts(exit)).toBe(true);
};

const silentTwice = Effect.fnUntraced(function* (w: ReturnType<typeof workerClockWorld>) {
  expect((yield* attempt).startedAt).toBe(iso(T0 - 1));
  yield* TestClock.setTime(T0);
  yield* turnAt("Brief", T0, `${ATTEMPT}:start`);
  yield* (yield* ConstellationDelivery).start();
  yield* TestClock.adjust(1);
  yield* finishObserved(WORKER, "completed", iso(T0 + 1));
  expect(w.turns.map((t) => t.startedAt)).toEqual([iso(T0 + 1)]);
  yield* TestClock.adjust(1);
  yield* finishObserved(WORKER, "completed", iso(STOPPED_AT));
  expect(
    [...(yield* graph()).notifications.values()].flatMap((notice) =>
      Predicate.isTagged(notice.item, "Stopped") ? [notice.queuedAt] : []
    )
  ).toEqual([iso(STOPPED_AT)]);
});

const drainStopped = Effect.fnUntraced(function* (w: ReturnType<typeof workerClockWorld>) {
  yield* w.scheduledAt(STOPPED_AT + DIGEST_MS);
  yield* TestClock.setTime(STOPPED_AT + DIGEST_MS);
  yield* delivered();
});

test("a worker silent after its Stopped notice settles lost when the 10-minute lease runs out, and the Lead hears it", async () => {
  const w = workerClockWorld();
  await w.run(
    Effect.gen(function* () {
      yield* startClock;
      yield* setup();
      yield* silentTwice(w);
      const delivery = yield* ConstellationDelivery;
      const due = STOPPED_AT + LEASE_MS;

      yield* w.scheduledAt(due);
      yield* drainStopped(w);
      yield* TestClock.setTime(due - 1);
      yield* delivery.flush();
      expect((yield* attempt).state).toBe("working");
      yield* TestClock.adjust(1);
      yield* lostSoon();
      expect((yield* attempt).settleReason).toBe("10 min silent · stopped notice unanswered");

      const page = yield* (yield* Constellations).logbook.read(
        { kind: "user" },
        { constellationId: CID, taskId: A }
      );

      expect(
        page.entries.filter(Predicate.isTagged("Lost")).map((e) => [e.author, e.text])
      ).toEqual([["polaris", "10 min silent · stopped notice unanswered"]]);
      expect(page.attempts.map((a) => a.state)).toEqual(["lost"]);

      yield* w.scheduledAt(due + DIGEST_MS);
      yield* TestClock.adjust(DIGEST_MS);
      yield* delivered();
      yield* delivery.flush();
      expect([...w.prompts, ...w.steers].join("\n")).toContain(
        "A: attempt 1 lost (10 min silent · stopped notice unanswered)."
      );
    })
  );
}, 60_000);

test("a lease runs out no sooner than Waiting on Background Work that started after the Stopped notice", async () => {
  const w = workerClockWorld(undefined, false);
  await w.run(
    Effect.gen(function* () {
      yield* startClock;
      yield* setup(undefined, "claude");
      yield* silentTwice(w);
      const delivery = yield* ConstellationDelivery;
      yield* drainStopped(w);
      const lease = yield* w.scheduledAt(STOPPED_AT + LEASE_MS);

      const background = (tasks: ReadonlyArray<BackgroundTask>) =>
        signal(WORKER, { type: "harness.backgroundTasksChanged", tasks });

      yield* TestClock.setTime(STOPPED_AT + 60_000);
      yield* awaitDelivery((yield* background([SCRIPT])).sequence);
      const ceiling = yield* w.scheduledAt(STOPPED_AT + WAIT_CEILING_MS);
      assertCancelled(lease);
      const clearedAt = STOPPED_AT + 9 * 60_000;
      yield* TestClock.setTime(clearedAt);
      yield* awaitDelivery((yield* background([])).sequence);
      const due = clearedAt + WAIT_GRACE_MS;
      yield* w.scheduledAt(due);
      assertCancelled(ceiling);

      for (const at of [STOPPED_AT + LEASE_MS, due - 1]) {
        yield* TestClock.setTime(at);
        yield* delivery.flush();
        expect((yield* attempt).state).toBe("working");
      }

      yield* TestClock.adjust(1);
      yield* lostSoon();
    })
  );
}, 60_000);

test("activity from the Attempt within the lease cancels it: a Turn, or a progress report", async () => {
  for (const activity of ["turn", "progress"] as const) {
    const w = workerClockWorld();
    await w.run(
      Effect.gen(function* () {
        yield* startClock;
        yield* setup();
        yield* silentTwice(w);
        const delivery = yield* ConstellationDelivery;
        yield* drainStopped(w);
        const lease = yield* w.scheduledAt(STOPPED_AT + LEASE_MS);
        const activeAt = STOPPED_AT + 60_000;
        yield* TestClock.setTime(activeAt);

        if (activity === "turn") yield* turnAt("Keep going", activeAt);
        else
          yield* (yield* Constellations).command(
            { kind: "session", sessionId: WORKER },
            CommandId.make("progress"),
            C.WorkerProgress.make({
              constellationId: CID,
              attemptId: ATTEMPT,
              note: "Still here",
              completed: null,
              total: null,
            })
          );
        yield* delivery.flush();
        assertCancelled(lease);
        yield* TestClock.setTime(STOPPED_AT + 2 * LEASE_MS);
        yield* delivery.flush();
        expect((yield* attempt).state).toBe("working");
      })
    );
  }
}, 60_000);

test("an overdue lease does not settle during the owner's pause", async () => {
  const w = workerClockWorld();
  await w.run(
    Effect.gen(function* () {
      yield* startClock;
      yield* setup();
      yield* silentTwice(w);
      yield* drainStopped(w);
      const delivery = yield* ConstellationDelivery;
      const due = STOPPED_AT + LEASE_MS;
      const lease = yield* w.scheduledAt(due);
      const graphs = yield* Constellations;

      const set = (action: SetConstellationStateAction) =>
        graphs.command(
          { kind: "user" },
          CommandId.make(`lease-${action._tag}`),
          C.SetState.make({ constellationId: CID, action })
        );

      yield* set(SetConstellationStateAction.cases.Pause.make({}));
      yield* delivery.flush();
      assertCancelled(lease);
      yield* TestClock.setTime(due + 1);
      yield* delivery.flush();
      expect((yield* attempt).state).toBe("working");

      yield* set(SetConstellationStateAction.cases.Resume.make({}));
      yield* delivery.flush();
      expect((yield* attempt).state).toBe("lost");
    })
  );
}, 60_000);

test("a stale Attempt on an Offline Host never expires", async () => {
  const w = workerClockWorld();
  await w.run(
    Effect.gen(function* () {
      yield* startClock;
      yield* setup();
      yield* silentTwice(w);
      const delivery = yield* ConstellationDelivery;
      yield* drainStopped(w);
      const lease = yield* w.scheduledAt(STOPPED_AT + LEASE_MS);
      yield* observeWorkerHost(HOST, true).pipe(Effect.provideService(ConstellationOwner, HOST));
      yield* delivery.flush();
      expect((yield* graph()).stale.has(ATTEMPT)).toBe(true);
      assertCancelled(lease);
      yield* TestClock.setTime(STOPPED_AT + 6 * LEASE_MS);
      yield* delivery.flush();
      expect((yield* attempt).state).toBe("working");
    })
  );
}, 60_000);

test("a worker interrupted a second time settles lost after the lease, re-armed from the fold on restart", async () => {
  const dir = newTempDir("lease-", { short: true });
  dirs.push(dir);
  const file = join(dir, "state.sqlite");
  const first = T0 + 60_000;
  const second = first + 60_000;

  const w = workerClockWorld(file);
  await w.run(
    Effect.gen(function* () {
      yield* startClock;
      yield* setup();
      const store = yield* EventStore;
      yield* TestClock.setTime(T0);
      yield* turnAt("Work", T0);
      yield* TestClock.setTime(first);
      yield* recoverSession({ store }, WORKER, "restart", iso(first));
      const proof = (yield* graph()).interruptions.get(ATTEMPT)!;
      yield* recoverAttempt({ sessionId: WORKER, interruptionId: proof.interruptionId }).pipe(
        Effect.provideService(ConstellationOwner, HOST)
      );
      expect(w.turns.map((turn) => turn.id)).toEqual([proof.turnId]);
      yield* TestClock.setTime(second);
      yield* recoverSession({ store }, WORKER, "restart", iso(second));
      expect((yield* graph()).interruptions.get(ATTEMPT)?.at).toBe(iso(second));
    })
  );

  const restarted = workerClockWorld(file);
  await restarted.run(
    Effect.gen(function* () {
      const delivery = yield* ConstellationDelivery;
      yield* TestClock.setTime(second + 1_000);
      yield* delivery.start();
      yield* awaitDelivery();
      yield* restarted.scheduledAt(second + LEASE_MS);
      yield* TestClock.setTime(second + LEASE_MS - 1);
      yield* delivery.flush();
      expect((yield* attempt).state).toBe("working");
      yield* TestClock.adjust(1);
      yield* lostSoon();
      expect((yield* attempt).settleReason).toBe("10 min silent · interrupted twice");
    })
  );
}, 60_000);
