/**
 * Deterministic Effect 4 HostScheduler shim for Tear model tests (ENG-1441).
 *
 * `@anomaly/tear@0.3.0`'s `@anomaly/tear/host/effect` imports `effect/crypto/SecureRandom` and
 * `effect/crypto/WebCrypto`, which require Effect >= 4.1; Polaris pins `effect@4.0.0-rc.118`.
 * This small shim bridges Tear's `StepScheduler` directly onto Effect 4's `Scheduler.Scheduler`
 * and a virtual `Clock.Clock` so local `host()` tests get fiber-level `--schedule random|pct`
 * interleavings, `concurrency` rounds, and `--twice`-deterministic replays without upgrading Effect.
 */
import type { HostScheduler, Schedule, ScheduleLog, SchedulerSettle } from "@anomaly/tear/host";
import { StepScheduler } from "@anomaly/tear/host/schedule";
import { Clock, Context, Duration, Effect, Fiber, Scheduler } from "effect";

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

export interface EffectStepSchedulerOptions {
  /** Fiber operation budget before automatic yield (clamped to >= 3 for Effect 4's trampoline). */
  readonly maxOpsBeforeYield?: number;
}

/**
 * Local `HostScheduler` that drives Effect 4 fibers through Tear's `StepScheduler` and a virtual
 * `Clock.Clock`. Return it from `host({ scheduler: (app) => app.sched })`.
 */
export class EffectStepScheduler implements HostScheduler {
  readonly steps = new StepScheduler();
  private nextDispatcherId = 1;
  private nextSleepId = 1;
  private nowNs = 0n;
  private readonly queue: Array<QueuedTask> = [];
  private readonly sleeps: Array<PendingSleep> = [];
  private readonly labels = new Map<number, string>();
  private readonly liveFibers = new Set<Fiber.Fiber<unknown, unknown>>();
  readonly scheduler: Scheduler.Scheduler;
  readonly clock: Clock.Clock;
  readonly context: Context.Context<never>;

  constructor(options: EffectStepSchedulerOptions = {}) {
    const capOps = Math.max(3, options.maxOpsBeforeYield ?? 4);
    this.scheduler = {
      executionMode: "async",
      shouldYield: (fiber) => fiber.currentOpCount >= capOps,
      makeDispatcher: () => {
        const dispatcherId = this.nextDispatcherId++;
        const current = Fiber.getCurrent();
        const label = current?.getRef(TaskLabel) ?? null;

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
      },
    };

    this.clock = {
      currentTimeMillisUnsafe: () => Number(this.nowNs / 1_000_000n),
      currentTimeMillis: Effect.sync(() => Number(this.nowNs / 1_000_000n)),
      currentTimeNanosUnsafe: () => this.nowNs,
      currentTimeNanos: Effect.sync(() => this.nowNs),
      monotonicTimeNanosUnsafe: () => this.nowNs,
      monotonicTimeNanos: Effect.sync(() => this.nowNs),
      sleep: (duration) => {
        if (Duration.isZero(duration) || Duration.isNegative(duration)) return Effect.void;

        if (!Duration.isFinite(duration)) return Effect.never;
        const deltaNs = Duration.toNanosUnsafe(duration);

        return Effect.callback((resume) => {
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
      },
    };

    this.context = Context.make(Scheduler.Scheduler, this.scheduler).pipe(
      Context.add(Scheduler.MaxOpsBeforeYield, capOps),
      Context.add(Clock.Clock, this.clock)
    );
  }

  begin(schedule: Schedule | undefined, continuation?: boolean): void {
    this.steps.begin(schedule, continuation);
  }

  log(): ScheduleLog {
    return this.steps.log();
  }

  /** Forks `eff` onto this deterministic scheduler and virtual clock, yielding before its first op. */
  fork<A, E>(eff: Effect.Effect<A, E>, label?: string): Fiber.Fiber<A, E> {
    const labeled = label === undefined ? eff : labelTask(label, eff);
    const wrapped = Effect.andThen(Effect.yieldNow, labeled);
    const fiber = Effect.runForkWith(this.context)(wrapped, { scheduler: this.scheduler });

    if (!fiber.pollUnsafe()) {
      this.liveFibers.add(fiber);
      fiber.addObserver(() => {
        this.liveFibers.delete(fiber);
      });
    }

    return fiber;
  }

  /** Advances the virtual clock to the earliest pending `Effect.sleep` and wakes due sleeps. */
  advanceToNextSleep(): boolean {
    let best: PendingSleep | null = null;

    for (const s of this.sleeps) {
      if (s.cancelled) continue;

      if (best === null || s.dueNs < best.dueNs) best = s;
    }

    if (best === null) return false;

    if (best.dueNs > this.nowNs) this.nowNs = best.dueNs;
    this.wakeDueSleeps();

    return true;
  }

  private wakeDueSleeps(): void {
    this.sleeps.sort((a, b) => (a.dueNs < b.dueNs ? -1 : a.dueNs > b.dueNs ? 1 : a.id - b.id));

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

  /** Pumps all runnable fibers to quiet, asking `StepScheduler` whenever 2+ fibers are runnable. */
  pump(maxQuanta = 50_000): void {
    for (let q = 0; q < maxQuanta; q++) {
      this.wakeDueSleeps();
      const heads = this.computeHeads();

      if (heads.length === 0) return;

      const chosen =
        heads.length === 1
          ? heads[0]!
          : (() => {
              const picked = this.steps.pick(
                heads.map((h) => {
                  const label = this.labels.get(h.dispatcherId);

                  return label === undefined
                    ? { id: String(h.dispatcherId) }
                    : { id: String(h.dispatcherId), label };
                })
              );

              return heads.find((h) => String(h.dispatcherId) === picked.id) ?? heads[0]!;
            })();

      const index = this.queue.indexOf(chosen);

      if (index !== -1) this.queue.splice(index, 1);
      chosen.run();
    }
  }

  /** Pumps to quiet, advancing across up to `maxSleeps` pending virtual `Effect.sleep` timers. */
  pumpWithSleeps(maxSleeps = 4): void {
    this.pump();

    for (let i = 0; i < maxSleeps; i++) {
      if (!this.advanceToNextSleep()) break;
      this.pump();
    }
  }

  async settle(): Promise<SchedulerSettle> {
    this.pump();

    return { settled: true, reason: "idle", pendingIo: [], nextTimerNs: null };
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
  }
}
