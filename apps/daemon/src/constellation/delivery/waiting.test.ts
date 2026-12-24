import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { AttemptId, BackgroundTask, CommandId, type HarnessKind } from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import { TestClock } from "effect/testing";
import { C, CID, HOST, report } from "../../engine/constellation.testing.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { emptyResources } from "../../resources/model.ts";
import { EventStore } from "../../store/EventStore.ts";
import { workerLine } from "../slots.ts";
import { stallAudit } from "../stall.ts";
import { Constellations } from "../service.ts";
import { WAIT_CEILING_MS, WAIT_GRACE_MS } from "../waiting.ts";
import { ConstellationDelivery } from "./index.ts";
import { awaitDelivery, WORKER, finish, finishObserved, setup, signal, wait } from "./testing.ts";
import { T0, iso, startClock, turnAt, workerClockWorld } from "./workerClock.testing.ts";

const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) removeTempDir(dir);
});

const ATTEMPT = AttemptId.make("a1");

const SCRIPT = new BackgroundTask({ id: "bash-1", kind: "command", description: "bench.sh" });

const background = (tasks: ReadonlyArray<BackgroundTask>) =>
  signal(WORKER, { type: "harness.backgroundTasksChanged", tasks });

const brief = (at: number = T0) => turnAt("Brief", at, `${ATTEMPT}:start`);

const graph = Effect.fnUntraced(function* () {
  const model = yield* (yield* EventStore).model;

  return { record: model.constellations.get(CID)!, sessions: model.sessions };
});

const stopped = Effect.fnUntraced(function* () {
  const { record } = yield* graph();

  return [...record.notifications.values()].filter((n) => Predicate.isTagged(n.item, "Stopped"));
});

/** Waits until exactly one Stopped notification is queued for the Lead. */
const stoppedOnce = Effect.fnUntraced(function* () {
  const store = yield* EventStore;

  yield* wait(() =>
    stopped().pipe(
      Effect.map((s) => s.length === 1),
      Effect.provideService(EventStore, store)
    )
  );
});

const host = (now: number) => ({ hostId: HOST, resources: emptyResources(), now });

/** The worker line and stall audit the Lead's `status` and digest read at `now`. */
const seen = Effect.fnUntraced(function* (now: number) {
  const { record, sessions } = yield* graph();
  const attempt = record.graph.attempts.find((a) => a.id === ATTEMPT)!;

  return {
    line: workerLine(record, attempt, sessions.get(WORKER)!, host(now)),
    audit: stallAudit(record, sessions, host(now)),
  };
});

/** The worker's brief Turn ends silently once, so it is nudged; the nudge Turn is left running. */
const nudgedOnce = Effect.fnUntraced(function* (w: ReturnType<typeof claudeWorld>) {
  yield* TestClock.setTime(T0);
  yield* brief();
  yield* (yield* ConstellationDelivery).start();
  yield* finishObserved(WORKER, "completed", iso(T0));
  expect(w.turns.map((turn) => turn.startedAt)).toEqual([iso(T0)]);
});

const declare = (on: string, minutes: number, now: number) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(now);
    const graphs = yield* Constellations;
    yield* graphs.command(
      { kind: "session", sessionId: WORKER },
      CommandId.make(crypto.randomUUID()),
      C.WorkerProgress.make({
        constellationId: CID,
        attemptId: ATTEMPT,
        note: `Waiting on ${on}`,
        completed: null,
        total: null,
        waiting: { on, until: iso(now + minutes * 60_000) },
      })
    );
  });

const claudeWorld = (file?: string) => workerClockWorld(file, false);

const start = (harness: HarnessKind) => startClock.pipe(Effect.andThen(setup(undefined, harness)));

test("a Claude Code worker that ends its Turn on a background command is waiting, not stopped or stalled", async () => {
  const w = claudeWorld();
  await w.run(
    Effect.gen(function* () {
      yield* start("claude");
      yield* nudgedOnce(w);
      // The nudge Turn starts a 9-minute script in the background and ends to wait on it.
      const reported = yield* background([SCRIPT]);
      yield* awaitDelivery(reported.sequence);
      yield* finishObserved(WORKER, "completed", iso(T0 + 1000));

      for (const now of [T0 + 1000, T0 + 9 * 60_000]) {
        yield* TestClock.setTime(now);
        yield* (yield* ConstellationDelivery).flush();
        const { record } = yield* graph();
        expect(
          [...record.notifications.values()].filter((n) => Predicate.isTagged(n.item, "Stopped"))
        ).toEqual([]);
        const { line, audit } = yield* seen(now);
        expect(line).toStartWith("Worker: waiting on a command");
        expect(line).toContain('("bench.sh")');
        expect(audit).toBeNull();
      }

      expect(w.turns).toHaveLength(1);

      // The script reports and Claude Code starts its own Turn: the worker is working again.
      yield* background([]);
      yield* turnAt("[Background task continuation]", T0 + 9 * 60_000 + 1);
      expect((yield* seen(T0 + 9 * 60_000 + 1000)).line).toBe("Worker: Turn running");
    })
  );
});

test("background work that ends with no Turn after the grace gets the silent end: nudge, then Stopped", async () => {
  const w = claudeWorld();
  await w.run(
    Effect.gen(function* () {
      yield* start("claude");
      yield* TestClock.setTime(T0);
      yield* brief();
      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();
      yield* background([SCRIPT]);
      yield* finishObserved(WORKER, "completed", iso(T0));
      const firstClear = T0 + 5 * 60_000;
      const firstGrace = firstClear + WAIT_GRACE_MS;
      yield* TestClock.setTime(firstClear);
      yield* awaitDelivery((yield* background([])).sequence);
      yield* w.scheduledAt(firstGrace);
      expect((yield* seen(firstClear)).line).toStartWith("Worker: waiting on background work");

      yield* TestClock.setTime(firstGrace - 1);
      yield* delivery.flush();
      expect(w.turns).toHaveLength(0);
      yield* TestClock.adjust(1);
      yield* wait(() => Effect.succeed(w.turns.length === 1));
      expect(w.turns[0]?.startedAt).toBe(iso(firstGrace));
      expect(w.prompts[0]).toContain("Your Attempt isn't claimed");

      // The nudged worker waits on a second command that also never wakes it: now it stopped.
      yield* background([SCRIPT]);
      yield* TestClock.setTime(T0 + 8 * 60_000);
      yield* finishObserved(WORKER, "completed", iso(T0 + 8 * 60_000));
      const secondClear = T0 + 9 * 60_000;
      const secondGrace = secondClear + WAIT_GRACE_MS;
      yield* TestClock.setTime(secondClear);
      yield* awaitDelivery((yield* background([])).sequence);
      yield* w.scheduledAt(secondGrace);
      yield* TestClock.setTime(secondGrace - 1);
      yield* delivery.flush();
      expect(yield* stopped()).toEqual([]);
      yield* TestClock.adjust(1);
      yield* stoppedOnce();
      expect((yield* stopped()).map((notice) => notice.queuedAt)).toEqual([iso(secondGrace)]);
      expect(w.turns).toHaveLength(1);
    })
  );
}, 60_000);

test("a wait past the ceiling is a silent end, and the wake survives a Daemon restart", async () => {
  const dir = newTempDir("wait-ceiling-", { short: true });
  dirs.push(dir);
  const file = join(dir, "state.sqlite");

  const w = claudeWorld(file);
  await w.run(
    Effect.gen(function* () {
      yield* start("claude");
      yield* nudgedOnce(w);
      yield* background([SCRIPT]);
      yield* TestClock.setTime(T0 + 1000);
      yield* finishObserved(WORKER, "completed", iso(T0 + 1000));
      yield* w.scheduledAt(T0 + 1000 + WAIT_CEILING_MS);
    })
  );

  const restarted = claudeWorld(file);
  await restarted.run(
    Effect.gen(function* () {
      const delivery = yield* ConstellationDelivery;
      yield* TestClock.setTime(T0 + 1000);
      yield* delivery.start();
      yield* awaitDelivery();
      const due = T0 + 1000 + WAIT_CEILING_MS;
      yield* restarted.scheduledAt(due);
      yield* TestClock.setTime(due - 1);
      yield* delivery.flush();
      expect(yield* stopped()).toEqual([]);
      expect((yield* seen(T0 + 1000 + WAIT_CEILING_MS - 1)).audit).toBeNull();
      yield* TestClock.adjust(1);
      yield* stoppedOnce();
      expect((yield* stopped()).map((notice) => notice.queuedAt)).toEqual([iso(due)]);
      expect((yield* seen(due)).line).toStartWith("Worker: idle");
    })
  );
}, 60_000);

test("a declared wait holds until the worker's next Turn, and a Claim clears it", async () => {
  const w = claudeWorld();
  await w.run(
    Effect.gen(function* () {
      // Codex never wakes on its own, so only the declared wait holds off the nudge.
      yield* start("codex");
      yield* TestClock.setTime(T0);
      yield* brief();
      yield* (yield* ConstellationDelivery).start();
      yield* declare("pre-push hook", 10, T0);
      yield* finishObserved(WORKER, "completed", iso(T0 + 1000));
      expect(w.turns).toHaveLength(0);
      expect((yield* seen(T0 + 60_000)).line).toStartWith('Worker: waiting on "pre-push hook"');

      // The user messages the worker: that Turn clears the wait, so its silent end is nudged.
      yield* turnAt("How is it going?", T0 + 110_000);
      yield* finishObserved(WORKER, "completed", iso(T0 + 120_000));
      expect(w.turns).toHaveLength(1);

      // Declared again in the nudge Turn, then the worker claims: the Claim ends the wait.
      yield* declare("pre-push hook", 10, T0 + 130_000);
      const graphs = yield* Constellations;
      yield* graphs.command(
        { kind: "session", sessionId: WORKER },
        CommandId.make(crypto.randomUUID()),
        C.WorkerClaim.make({ constellationId: CID, attemptId: ATTEMPT, claim: report() })
      );
      yield* finish(WORKER, "completed", iso(T0 + 140_000));
      const { record, sessions } = yield* graph();
      const attempt = record.graph.attempts.find((a) => a.id === ATTEMPT)!;
      expect(attempt.state).toBe("review");
      expect(workerLine(record, attempt, sessions.get(WORKER)!, host(T0 + 150_000))).not.toContain(
        "waiting"
      );
    })
  );
});

test("a crash while Idle ends a declared wait: the Lead sees no wait, and the worker is nudged, then Stopped", async () => {
  const w = claudeWorld();
  await w.run(
    Effect.gen(function* () {
      yield* start("codex");
      yield* TestClock.setTime(T0);
      yield* brief();
      yield* (yield* ConstellationDelivery).start();

      const crash = (at: number) =>
        Effect.gen(function* () {
          yield* TestClock.setTime(at);

          const exited = yield* signal(WORKER, {
            type: "harness.exited",
            error: "codex app-server exited with code 1",
            errorRecorded: false,
            at: iso(at),
          });

          yield* awaitDelivery(exited.sequence);
        });

      yield* declare("pre-push hook", 30, T0);
      yield* finishObserved(WORKER, "completed", iso(T0 + 1000));
      expect(w.turns).toHaveLength(0);
      yield* crash(T0 + 60_000);
      yield* wait(() => Effect.succeed(w.turns.length === 1));
      expect(w.prompts[0]).toContain("Your Attempt isn't claimed");

      yield* declare("pre-push hook", 30, T0 + 70_000);
      yield* finishObserved(WORKER, "completed", iso(T0 + 80_000));
      expect((yield* seen(T0 + 80_000)).line).toStartWith('Worker: waiting on "pre-push hook"');
      yield* crash(T0 + 90_000);
      yield* stoppedOnce();
      expect((yield* seen(T0 + 90_000)).line).toStartWith("Worker: idle");
      expect(w.turns).toHaveLength(1);
    })
  );
}, 60_000);

test("a Codex worker with background processes is nudged at once, as before", async () => {
  const w = claudeWorld();
  await w.run(
    Effect.gen(function* () {
      yield* start("codex");
      yield* TestClock.setTime(T0);
      yield* brief();
      yield* (yield* ConstellationDelivery).start();
      yield* background([SCRIPT]);
      yield* finishObserved(WORKER, "completed", iso(T0));
      expect(w.turns).toHaveLength(1);
      expect(w.prompts[0]).toContain("Your Attempt isn't claimed");
    })
  );
});

test("after a Daemon restart stops the background work, the silent-end nudge carries the restart note", async () => {
  const w = claudeWorld();
  await w.run(
    Effect.gen(function* () {
      yield* start("claude");
      yield* TestClock.setTime(T0);
      yield* brief();
      yield* (yield* ConstellationDelivery).start();
      yield* background([SCRIPT]);
      yield* finishObserved(WORKER, "completed", iso(T0));
      const restartedAt = T0 + 60_000;
      const due = restartedAt + WAIT_GRACE_MS;
      yield* TestClock.setTime(restartedAt);

      const recovered = yield* signal(WORKER, {
        type: "daemon.recover",
        cause: "restart",
        at: iso(restartedAt),
      });

      yield* awaitDelivery(recovered.sequence);
      yield* w.scheduledAt(due);
      yield* TestClock.setTime(due - 1);
      yield* (yield* ConstellationDelivery).flush();
      expect(w.turns).toHaveLength(0);
      yield* TestClock.adjust(1);
      yield* wait(() => Effect.succeed(w.turns.length === 1));
      expect(w.turns[0]?.startedAt).toBe(iso(due));
      expect(w.prompts[0]).toContain(
        "The Polaris Daemon restarted, so this background work was stopped. It will not report back:\n- command: bench.sh"
      );
      expect(w.prompts[0]).toContain("Your Attempt isn't claimed");
    })
  );
}, 60_000);
