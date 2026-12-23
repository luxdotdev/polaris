/**
 * Deterministic Effect 4 HostScheduler shim for Tear model tests (ENG-1441).
 *
 * `@anomaly/tear@0.3.0`'s `@anomaly/tear/host/effect` imports `effect/crypto/SecureRandom` and
 * `effect/crypto/WebCrypto`, which require Effect >= 4.1; Polaris pins `effect@4.0.0-rc.118`.
 * This shim bridges Tear's `StepScheduler` directly onto Effect 4's `Scheduler.Scheduler`
 * and a virtual `Clock.Clock` so local `host()` tests get fiber-level `--schedule random|pct`
 * interleavings, `concurrency` rounds, and `--twice`-deterministic replays without upgrading Effect.
 *
 * Whether work is stuck is decided by scheduler progress (no runnable fiber, no due timer), never
 * by wall-clock time, so a model test behaves the same under any machine load. See the README.
 */
import type { HostScheduler, Schedule, ScheduleLog, SchedulerSettle } from "@anomaly/tear/host";
import { StepScheduler } from "@anomaly/tear/host/schedule";
import { Cause, Clock, Context, Duration, Effect, Exit, Fiber, Layer, Scheduler } from "effect";

/** Stable label read when a fiber allocates its dispatcher, used by saved Tear schedules. */
export const TaskLabel = Context.Reference<string | null>("polaris/tear/TaskLabel", {
  defaultValue: () => null,
});

/** Runs `effect` with `label` attached so Tear's schedule decisions address its fiber by name. */
export const labelTask = <A, E, R>(
  label: string,
  effect: Effect.Effect<A, E, R>
): Effect.Effect<A, E, R> => Effect.provideService(effect, TaskLabel, label);

interface QueuedTask {
  readonly dispatcherId: number;
  readonly priority: number;
  readonly run: () => void;
}

interface PendingSleep {
  readonly id: number;
  readonly dueNs: bigint;
  cancelled: boolean;
  readonly wake: () => void;
}

interface RunEntry {
  done: boolean;
  readonly fail: (error: Error) => void;
}

type PumpOutcome = "done" | "idle" | "quanta";

/** Quanta left for one drive or settle, shared across its pumps. */
type QuantaBudget = { left: number };

export interface EffectStepSchedulerOptions {
  /** Fiber operation budget before automatic yield (clamped to >= 3 for Effect 4's trampoline). */
  readonly maxOpsBeforeYield?: number;
  /** The virtual wall clock's start, in Unix-epoch milliseconds (default 0); monotonic time starts at 0. */
  readonly epochMs?: number;
  /** A safety cap on scheduler quanta per `run`, `runNow` or `settle` (default 100 000). */
  readonly maxQuanta?: number;
  /**
   * How long `settle(waitFor)` waits, in real milliseconds, for outside work the caller declared
   * (default 10 000). Only declared outside work can spend real time; fibers never do.
   */
  readonly ioDeadlineMs?: number;
}

/** Thrown (or rejected) when awaited effects can't finish: no fiber runnable and no timer due. */
export class SchedulerStalled extends Error {
  constructor(reason: string) {
    super(`EffectStepScheduler: effect stalled before settling (${reason})`);
    this.name = "SchedulerStalled";
  }
}

const microtasks = async (rounds = 4) => {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
};

const macrotask = () => new Promise<void>((resolve) => setImmediate(resolve));

const realDelay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const byDue = (a: PendingSleep, b: PendingSleep) =>
  a.dueNs < b.dueNs ? -1 : a.dueNs > b.dueNs ? 1 : a.id - b.id;

/**
 * Local `HostScheduler` that drives Effect 4 fibers through Tear's `StepScheduler` and a virtual
 * `Clock.Clock`. Return it from `host({ scheduler: (app) => app.sched })`.
 */
export class EffectStepScheduler implements HostScheduler {
  readonly steps = new StepScheduler();
  private nextDispatcherId = 1;
  private nextSleepId = 1;
  private nowNs = 0n;
  private readonly epochNs: bigint;
  private readonly maxQuanta: number;
  private readonly ioDeadlineMs: number;
  private observing = false;
  private running: Array<RunEntry> = [];
  private readonly queue: Array<QueuedTask> = [];
  private readonly sleeps: Array<PendingSleep> = [];
  private readonly labels = new Map<number, string>();
  private readonly liveFibers = new Set<Fiber.Fiber<unknown, unknown>>();
  readonly scheduler: Scheduler.Scheduler;
  readonly clock: Clock.Clock;
  readonly context: Context.Context<never>;
  /** The scheduler and virtual clock as a Layer, to build an app's services on. */
  readonly layer: Layer.Layer<never>;

  constructor(options: EffectStepSchedulerOptions = {}) {
    const capOps = Math.max(3, options.maxOpsBeforeYield ?? 4);
    this.epochNs = BigInt(options.epochMs ?? 0) * 1_000_000n;
    this.maxQuanta = options.maxQuanta ?? 100_000;
    this.ioDeadlineMs = options.ioDeadlineMs ?? 10_000;
    this.scheduler = {
      executionMode: "async",
      shouldYield: (fiber) => fiber.currentOpCount >= capOps,
      makeDispatcher: () => this.makeDispatcher(),
    };
    this.clock = this.makeClock();
    this.context = Context.make(Scheduler.Scheduler, this.scheduler).pipe(
      Context.add(Scheduler.MaxOpsBeforeYield, capOps),
      Context.add(Clock.Clock, this.clock)
    );
    this.layer = Layer.succeedContext(this.context);
  }

  private makeDispatcher(): Scheduler.SchedulerDispatcher {
    const dispatcherId = this.nextDispatcherId++;
    // A fiber allocates its dispatcher lazily, on its first yield, so `current` is that fiber.
    const label = Fiber.getCurrent()?.getRef(TaskLabel) ?? null;

    if (label !== null) this.labels.set(dispatcherId, label);

    return {
      scheduleTask: (task, priority) => {
        this.queue.push({ dispatcherId, priority, run: task });
      },
      flush: () => {
        while (this.runHeadFor(dispatcherId)) {
          // Drain tasks queued on this dispatcher.
        }
      },
    };
  }

  private makeClock(): Clock.Clock {
    const wallMs = () => Number((this.epochNs + this.nowNs) / 1_000_000n);

    return {
      currentTimeMillisUnsafe: wallMs,
      currentTimeMillis: Effect.sync(wallMs),
      currentTimeNanosUnsafe: () => this.epochNs + this.nowNs,
      currentTimeNanos: Effect.sync(() => this.epochNs + this.nowNs),
      monotonicTimeNanosUnsafe: () => this.nowNs,
      monotonicTimeNanos: Effect.sync(() => this.nowNs),
      sleep: (duration) => this.sleep(duration),
    };
  }

  private sleep(duration: Duration.Duration): Effect.Effect<void> {
    if (Duration.isZero(duration) || Duration.isNegative(duration)) return Effect.yieldNow;

    if (!Duration.isFinite(duration)) return Effect.never;
    const deltaNs = Duration.toNanosUnsafe(duration);

    return Effect.callback<void>((resume) => {
      const entry: PendingSleep = {
        id: this.nextSleepId++,
        dueNs: this.nowNs + deltaNs,
        cancelled: false,
        wake: () => resume(Effect.void),
      };

      this.sleeps.push(entry);

      return Effect.sync(() => {
        entry.cancelled = true;
      });
    });
  }

  begin(schedule: Schedule | undefined, continuation = false): void {
    this.steps.begin(schedule, continuation);
    this.running = [];
  }

  log(): ScheduleLog {
    return this.steps.log();
  }

  /** A read-only hook (observe, choices, check) runs each effect alone, in default order. */
  beginObserve(): void {
    this.observing = true;
  }

  endObserve(): void {
    this.observing = false;
  }

  /** The virtual wall clock, in Unix-epoch milliseconds. */
  nowMs(): number {
    return Number((this.epochNs + this.nowNs) / 1_000_000n);
  }

  /** Moves the virtual clock forward by `ms` and wakes every sleep due by then, in due order. */
  advanceMs(ms: number): void {
    this.nowNs += BigInt(Math.max(0, Math.round(ms * 1_000_000)));
    this.wakeDueSleeps();
  }

  /** Forks `eff` onto this deterministic scheduler and virtual clock, yielding before its first op. */
  fork<A, E>(eff: Effect.Effect<A, E>, label?: string): Fiber.Fiber<A, E> {
    const body = Effect.andThen(Effect.yieldNow, eff);
    const wrapped = label === undefined ? body : labelTask(label, body);
    const fiber = Effect.runForkWith(this.context)(wrapped, { scheduler: this.scheduler });

    if (!fiber.pollUnsafe()) {
      this.liveFibers.add(fiber);
      fiber.addObserver(() => {
        this.liveFibers.delete(fiber);
      });
    }

    return fiber;
  }

  /**
   * Runs a step's effect to its end. Within a concurrent round the batch starts once every call
   * of the round has arrived (`calls` in the step's schedule); in a read-only hook it runs alone.
   * Rejects with `SchedulerStalled` when the batch can't finish, every call of it alike.
   */
  run<A, E>(effect: Effect.Effect<A, E>, label?: string): Promise<A> {
    const { entry, result } = this.start(effect, label);

    if (this.observing) return this.drive([entry]).then(() => result);

    this.running.push(entry);

    if (this.running.length < this.steps.expectedCalls()) return result;
    const batch = this.running;
    this.running = [];

    return this.drive(batch).then(() => result);
  }

  /** Runs one effect to its end now, outside any step's batch (open, close, a whole round). */
  runNow<A, E>(effect: Effect.Effect<A, E>, label?: string): Promise<A> {
    const { entry, result } = this.start(effect, label);

    return this.drive([entry]).then(() => result);
  }

  private start<A, E>(effect: Effect.Effect<A, E>, label: string | undefined) {
    const { promise: result, resolve, reject } = Promise.withResolvers<A>();
    const entry: RunEntry = { done: false, fail: reject };
    // A stall rejects every call of a batch; each caller handles its own promise.
    result.catch(() => {});

    this.fork(effect, label).addObserver((exit) => {
      entry.done = true;

      if (Exit.isSuccess(exit)) resolve(exit.value);
      else reject(Cause.squash(exit.cause));
    });

    return { entry, result };
  }

  private async drive(batch: ReadonlyArray<RunEntry>): Promise<void> {
    const outcome = await this.pumpAsync(() => batch.every((e) => e.done));

    if (outcome === "done") return;

    const reason =
      outcome === "quanta"
        ? `no result after ${this.maxQuanta} scheduler quanta`
        : "no fiber runnable and no timer due";

    for (const e of batch) if (!e.done) e.fail(new SchedulerStalled(reason));
  }

  /**
   * Pumps until `until()` holds or nothing can move: no fiber runnable after the microtasks and
   * one macrotask (for outside callbacks that already completed) have run.
   */
  private async pumpAsync(
    until: () => boolean,
    budget: QuantaBudget = { left: this.maxQuanta }
  ): Promise<PumpOutcome> {
    for (; budget.left > 0; budget.left--) {
      if (until()) return "done";

      if (this.runOne()) continue;
      await microtasks();

      if (until() || this.hasRunnable()) continue;
      await macrotask();
      await microtasks();

      if (until() || this.hasRunnable()) continue;

      return "idle";
    }

    return until() ? "done" : "quanta";
  }

  /**
   * Runs the step's remaining work to quiet. `waitFor` declares outside work the scheduler can't
   * see (a real `mkdtemp`, say): settling waits for it up to `ioDeadlineMs`, else reports `io`.
   */
  async settle(waitFor?: () => boolean): Promise<SchedulerSettle> {
    const deadline = performance.now() + this.ioDeadlineMs;
    const budget: QuantaBudget = { left: this.maxQuanta };

    // oxlint-disable-next-line polaris/no-capped-poll -- `ioDeadlineMs` is this scheduler's own contract: it reports `io`
    for (;;) {
      const outcome = await this.pumpAsync(() => false, budget);

      if (outcome === "quanta") return this.settleResult(false, "quanta", []);
      // Read after the pump (a fiber may have started I/O), then check what finishing I/O queued.
      const ioDone = waitFor === undefined || waitFor();

      if (this.hasDueWork()) continue;

      if (ioDone) return this.settleResult(true, "idle", []);

      if (performance.now() >= deadline) return this.settleResult(false, "io", ["waitFor"]);
      await realDelay(1);
    }
  }

  /** A fiber is queued, or a sleep is due on the virtual clock but not yet woken. */
  private hasDueWork(): boolean {
    return this.hasRunnable() || this.sleeps.some((s) => !s.cancelled && s.dueNs <= this.nowNs);
  }

  /** `settle`, failing the step with `SchedulerStalled` when the app didn't go quiet. */
  async settleOrThrow(waitFor?: () => boolean): Promise<SchedulerSettle> {
    const out = await this.settle(waitFor);

    if (!out.settled) {
      const io = out.pendingIo.length > 0 ? `: ${out.pendingIo.join(", ")}` : "";

      throw new SchedulerStalled(`settle reported ${out.reason}${io}`);
    }

    return out;
  }

  private settleResult(settled: boolean, reason: string, pendingIo: ReadonlyArray<string>) {
    return {
      settled,
      reason,
      pendingIo,
      nextTimerNs: this.nextTimerNs(),
    } satisfies SchedulerSettle;
  }

  /** The earliest pending `Effect.sleep`'s due time on the virtual monotonic clock, or null. */
  nextTimerNs(): bigint | null {
    let best: bigint | null = null;

    for (const s of this.sleeps) {
      if (!s.cancelled && (best === null || s.dueNs < best)) best = s.dueNs;
    }

    return best;
  }

  /** Advances the virtual clock to the earliest pending `Effect.sleep` and wakes due sleeps. */
  advanceToNextSleep(): boolean {
    const due = this.nextTimerNs();

    if (due === null) return false;

    if (due > this.nowNs) this.nowNs = due;
    this.wakeDueSleeps();

    return true;
  }

  private wakeDueSleeps(): void {
    this.sleeps.sort(byDue);

    while (this.sleeps.length > 0 && this.sleeps[0]!.dueNs <= this.nowNs) {
      const s = this.sleeps.shift()!;

      if (!s.cancelled) s.wake();
    }
  }

  private runHeadFor(dispatcherId: number): boolean {
    let bestIndex = -1;

    for (let i = 0; i < this.queue.length; i++) {
      const item = this.queue[i]!;

      if (item.dispatcherId !== dispatcherId) continue;

      if (bestIndex === -1 || item.priority < this.queue[bestIndex]!.priority) bestIndex = i;
    }

    if (bestIndex === -1) return false;
    const [item] = this.queue.splice(bestIndex, 1);
    item!.run();

    return true;
  }

  private hasRunnable(): boolean {
    return this.queue.length > 0;
  }

  private computeHeads(): Array<QueuedTask> {
    const firstByDisp = new Map<number, QueuedTask>();

    for (const item of this.queue) {
      const cur = firstByDisp.get(item.dispatcherId);

      if (cur === undefined || item.priority < cur.priority)
        firstByDisp.set(item.dispatcherId, item);
    }

    if (firstByDisp.size === 0) return [];
    let minPriority = Infinity;

    for (const head of firstByDisp.values()) {
      if (head.priority < minPriority) minPriority = head.priority;
    }

    return [...firstByDisp.values()]
      .filter((h) => h.priority === minPriority)
      .sort((a, b) => a.dispatcherId - b.dispatcherId);
  }

  /** The head to run next: Tear's pick when 2+ fibers can run, default order in a read-only hook. */
  private pickHead(heads: ReadonlyArray<QueuedTask>): QueuedTask {
    if (heads.length === 1 || this.observing) return heads[0]!;

    const picked = this.steps.pick(
      heads.map((h) => {
        const label = this.labels.get(h.dispatcherId);

        return label === undefined
          ? { id: String(h.dispatcherId) }
          : { id: String(h.dispatcherId), label };
      })
    );

    return heads.find((h) => String(h.dispatcherId) === picked.id) ?? heads[0]!;
  }

  /** Runs one scheduler quantum; false when no fiber is runnable. */
  private runOne(): boolean {
    this.wakeDueSleeps();
    const heads = this.computeHeads();

    if (heads.length === 0) return false;
    const chosen = this.pickHead(heads);
    const index = this.queue.indexOf(chosen);

    if (index !== -1) this.queue.splice(index, 1);
    chosen.run();

    return true;
  }

  /**
   * Pumps all runnable fibers to quiet, asking `StepScheduler` whenever 2+ fibers are runnable.
   * Throws `SchedulerStalled` when fibers are still runnable after `maxQuanta` quanta.
   */
  pump(maxQuanta = 50_000): void {
    for (let q = 0; q < maxQuanta; q++) {
      if (!this.runOne()) return;
    }

    if (this.hasRunnable()) {
      throw new SchedulerStalled(`fibers still runnable after ${maxQuanta} scheduler quanta`);
    }
  }

  /**
   * Pumps to quiet, advancing across up to `maxSleeps` pending virtual `Effect.sleep` timers.
   * Throws as `pump` does; returns the next timer still pending (`nextTimerNs`), or null.
   */
  pumpWithSleeps(maxSleeps = 4, maxQuanta = 50_000): bigint | null {
    this.pump(maxQuanta);

    for (let i = 0; i < maxSleeps; i++) {
      if (!this.advanceToNextSleep()) break;
      this.pump(maxQuanta);
    }

    return this.nextTimerNs();
  }

  teardown(): void {
    for (const s of this.sleeps) s.cancelled = true;
    this.sleeps.length = 0;

    for (const fiber of this.liveFibers) {
      try {
        fiber.interruptUnsafe();
      } catch {
        // Ignore teardown interruption errors.
      }
    }

    this.liveFibers.clear();
    this.queue.length = 0;
    this.running = [];
  }
}
