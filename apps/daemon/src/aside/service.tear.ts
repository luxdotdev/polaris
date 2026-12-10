import {
  applyAsideDelta,
  type AsideEntryId,
  DomainEvent,
  SuggestedReplySettings,
  TurnItem,
} from "@polaris/protocol";
import { StepScheduler, type TaskRef } from "@anomaly/tear/host/schedule";
import {
  assert,
  choice,
  expect,
  host,
  test,
  type Choice,
  type HostScheduler,
} from "@anomaly/tear/mbt";
import {
  Cause,
  Clock,
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Predicate,
  Queue,
  Result,
  Scheduler,
  Scope,
  Stream,
} from "effect";
import { Availability } from "../harness/availability/Availability.ts";
import { HarnessError } from "../harness/HarnessDriver.ts";
import { asidesOf } from "../store/asides.ts";
import { EventStore } from "../store/EventStore.ts";
import { agentSession, report, sessionId, turn, workspace } from "../suggestedReply/testing.ts";
import { AsideAnswering } from "./answering.ts";
import type { AsideRunner } from "./runner.ts";
import { Asides, TIMED_OUT, WENT_SILENT } from "./service.ts";

const S1 = sessionId;

const SILENCE_MS = 50;

const TIMEOUT_MS = 120;

const TaskLabel = Context.Reference<string | null>("polaris/tear/aside/TaskLabel", {
  defaultValue: () => null,
});

const labelTask = <A, E, R>(label: string, effect: Effect.Effect<A, E, R>) =>
  Effect.provideService(effect, TaskLabel, label);

interface ReadyLane extends TaskRef {
  readonly tasks: Array<() => void>;
}

interface PendingSleep {
  readonly wakeAtMs: number;
  readonly seq: number;
  readonly wake: () => void;
  cancelled: boolean;
}

class EffectStepScheduler implements HostScheduler {
  readonly steps = new StepScheduler();
  private readonly ready = new Map<string, ReadyLane>();
  private readonly sleeps: Array<PendingSleep> = [];
  nowMs = 1_700_000_000_000;
  private nextDispatcher = 0;
  private nextSleep = 0;
  private readonly maxOps: number;
  readonly runtimeContext: Context.Context<never>;

  constructor(maxOps = 4) {
    this.maxOps = Math.max(3, maxOps);

    const scheduler: Scheduler.Scheduler = {
      executionMode: "async",
      shouldYield: (fiber) => fiber.currentOpCount >= this.maxOps,
      makeDispatcher: () => {
        const id = String(++this.nextDispatcher);
        const current = Fiber.getCurrent();
        const label = current?.getRef(TaskLabel) ?? undefined;
        const lane: ReadyLane = label === undefined ? { id, tasks: [] } : { id, label, tasks: [] };

        return {
          scheduleTask: (task) => {
            lane.tasks.push(task);
            this.ready.set(id, lane);
          },
          flush: () => {
            while (lane.tasks.length > 0) {
              const next = lane.tasks.shift()!;

              if (lane.tasks.length === 0) this.ready.delete(id);
              next();
            }
          },
        };
      },
    };

    const clock: Clock.Clock = {
      currentTimeMillisUnsafe: () => this.nowMs,
      currentTimeMillis: Effect.sync(() => this.nowMs),
      currentTimeNanosUnsafe: () => BigInt(this.nowMs) * 1_000_000n,
      currentTimeNanos: Effect.sync(() => BigInt(this.nowMs) * 1_000_000n),
      monotonicTimeNanosUnsafe: () => BigInt(this.nowMs) * 1_000_000n,
      monotonicTimeNanos: Effect.sync(() => BigInt(this.nowMs) * 1_000_000n),
      sleep: (duration) =>
        Effect.suspend(() => {
          const ms = Math.max(0, Duration.toMillis(duration));

          if (ms === 0) return Effect.yieldNow;
          const gate = Deferred.makeUnsafe<void>();

          const entry: PendingSleep = {
            wakeAtMs: this.nowMs + ms,
            seq: ++this.nextSleep,
            wake: () => {
              Deferred.doneUnsafe(gate, Exit.void);
            },
            cancelled: false,
          };

          this.sleeps.push(entry);

          return Deferred.await(gate).pipe(
            Effect.onInterrupt(() =>
              Effect.sync(() => {
                entry.cancelled = true;
              })
            )
          );
        }),
    };

    this.runtimeContext = Context.make(Scheduler.Scheduler, scheduler).pipe(
      Context.add(Scheduler.MaxOpsBeforeYield, this.maxOps),
      Context.add(Clock.Clock, clock)
    );
  }

  begin(schedule: Parameters<StepScheduler["begin"]>[0], continuation?: boolean) {
    this.steps.begin(schedule, continuation);
  }

  log() {
    return this.steps.log();
  }

  advanceMs(deltaMs: number) {
    const target = this.nowMs + deltaMs;
    this.nowMs = target;

    const due = this.sleeps
      .filter((s) => !s.cancelled && s.wakeAtMs <= target)
      .toSorted((a, b) => (a.wakeAtMs !== b.wakeAtMs ? a.wakeAtMs - b.wakeAtMs : a.seq - b.seq));

    for (const s of due) {
      s.cancelled = true;
      s.wake();
    }
  }

  private pumpSync(limit = 50_000) {
    let steps = 0;

    while (this.ready.size > 0 && steps < limit) {
      const runnable = [...this.ready.values()];
      const chosen = runnable.length === 1 ? runnable[0]! : this.steps.pick(runnable);
      const task = chosen.tasks.shift()!;

      if (chosen.tasks.length === 0) this.ready.delete(chosen.id);
      task();
      steps++;
    }
  }

  async run<A, E>(effect: Effect.Effect<A, E, never>): Promise<A> {
    const fiber = Effect.runFork(
      Effect.yieldNow.pipe(Effect.andThen(effect), Effect.provideContext(this.runtimeContext))
    );

    let done = false;
    let outcome: Exit.Exit<A, E> | undefined;

    fiber.addObserver((exit) => {
      done = true;
      outcome = exit;
    });

    for (let spins = 0; !done && spins < 500; spins++) {
      this.pumpSync();

      if (done) break;
      await Promise.resolve();

      if (this.ready.size === 0 && !done) {
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
    }

    this.pumpSync();

    if (!done || outcome === undefined) {
      throw new Error("EffectStepScheduler.run did not settle");
    }

    if (Exit.isFailure(outcome)) {
      throw new Error(Cause.pretty(outcome.cause));
    }

    return outcome.value;
  }

  async settle(waitUntil?: () => boolean) {
    for (let i = 0; i < 40; i++) {
      this.pumpSync();

      if (this.ready.size === 0 && (waitUntil === undefined || waitUntil())) break;
      await new Promise((resolve) => setTimeout(resolve, 1));
    }

    this.pumpSync();

    return {
      settled: this.ready.size === 0,
      reason: this.ready.size === 0 ? "idle" : "quanta",
      pendingIo: [],
      nextTimerNs: null,
    };
  }

  teardown() {
    this.ready.clear();
    this.sleeps.length = 0;
  }
}

type RunnerCmd =
  | { readonly kind: "delta"; readonly text: string }
  | { readonly kind: "alive" }
  | { readonly kind: "finish" }
  | { readonly kind: "fail" };

type Act =
  | { op: "ask" }
  | { op: "delta"; text: string }
  | { op: "alive" }
  | { op: "finish" }
  | { op: "fail" }
  | { op: "stop" }
  | { op: "clear" }
  | { op: "advance"; ms: number };

type Reply =
  | { op: "ask"; ok: boolean; entry?: string; reason?: string }
  | { op: "delta"; sent: boolean }
  | { op: "alive"; sent: boolean }
  | { op: "finish"; sent: boolean }
  | { op: "fail"; sent: boolean }
  | { op: "stop"; ok: boolean }
  | { op: "clear"; ok: boolean }
  | { op: "advance"; ms: number };

interface Ending {
  readonly tag: string;
  readonly answer: string;
  readonly error: string | null;
  readonly endedAtMs: number;
}

/** One sign of life from the runner: the virtual clock read before it was sent and after. */
interface Sign {
  readonly beforeMs: number;
  afterMs: number;
}

interface EntryTrace {
  readonly alias: string;
  readonly entryId: AsideEntryId;
  readonly askedAtMs: number;
  readonly signs: Array<Sign>;
  deltasBeforeEnd: string;
  deltasAfterEnd: number;
  endings: Array<Ending>;
}

interface Snap {
  readonly answeringCount: number;
  readonly hasActiveRunner: boolean;
  readonly inFlight: number;
  readonly answeringMapSize: number;
  readonly traces: ReadonlyArray<{
    readonly alias: string;
    readonly sinceAskedMs: number | null;
    readonly longestQuietMs: number | null;
    readonly deltasBeforeEnd: string;
    readonly deltasAfterEnd: number;
    readonly endings: ReadonlyArray<Ending>;
  }>;
}

interface ActiveRunner {
  readonly alias: string;
  readonly cmds: Queue.Queue<RunnerCmd>;
  /** The entry it answers: the latest asked, since a session answers one at a time. */
  readonly trace: EntryTrace | undefined;
  done: boolean;
}

interface App {
  readonly sched: EffectStepScheduler;
  readonly scope: Scope.Closeable;
  readonly asides: Asides["Service"];
  readonly store: EventStore["Service"];
  readonly answering: AsideAnswering["Service"];
  readonly traces: Map<AsideEntryId, EntryTrace>;
  readonly traceOf: (entryId: AsideEntryId) => EntryTrace;
  readonly runners: Array<ActiveRunner>;
  lastEntryId: AsideEntryId | null;
}

const seedSession = (store: EventStore["Service"]) => {
  const t0 = turn(0, "working", "Fix the parser");
  const t0Done = turn(0);

  return store
    .commit({
      commandId: null,
      decide: () =>
        Effect.succeed([
          DomainEvent.cases.WorkspaceRegistered.make({ workspace }),
          DomainEvent.cases.SessionCreated.make({
            session: agentSession({ id: S1, harness: "codex", state: "idle" }),
          }),
          DomainEvent.cases.TurnStarted.make({ turn: t0 }),
          DomainEvent.cases.TurnItemCompleted.make({
            sessionId: S1,
            turnId: t0Done.id,
            item: TurnItem.cases.AssistantMessage.make({ id: "m-0", text: "Done." }),
            subagentId: null,
          }),
          DomainEvent.cases.TurnEnded.make({ turn: t0Done }),
        ]),
    })
    .pipe(Effect.orDie);
};

/**
 * An upper bound on the longest stretch without a sign of life before the entry ended; null
 * while it hasn't. Signs are taken in the order the runner sent them.
 */
const longestQuiet = (trace: EntryTrace): number | null => {
  const ended = trace.endings[0]?.endedAtMs;

  if (ended === undefined) return null;
  const marks = trace.signs.filter((sign) => sign.beforeMs <= ended);
  let longest = 0;
  let quietSince = trace.askedAtMs;

  for (const sign of marks) {
    longest = Math.max(longest, Math.min(sign.afterMs, ended) - quietSince);
    quietSince = sign.beforeMs;
  }

  return Math.max(longest, ended - quietSince);
};

const currentRunner = (app: App): ActiveRunner | undefined => app.runners.findLast((r) => !r.done);

const runAction = (app: App, action: Act): Effect.Effect<Reply> => {
  switch (action.op) {
    case "ask":
      return labelTask(
        "aside.ask",
        Effect.result(app.asides.ask(S1, "Status?")).pipe(
          Effect.map((res) => {
            if (Result.isFailure(res)) {
              const reason = Predicate.isTagged(res.failure, "AsideRefused")
                ? res.failure.reason
                : res.failure._tag;

              return { op: "ask" as const, ok: false, reason };
            }

            const entryId = res.success.entryId;
            app.lastEntryId = entryId;

            return { op: "ask" as const, ok: true, entry: app.traceOf(entryId).alias };
          })
        )
      );
    case "delta":
      return labelTask(
        "runner.delta",
        Effect.gen(function* () {
          const r = currentRunner(app);

          if (r === undefined) return { op: "delta" as const, sent: false };
          yield* Queue.offer(r.cmds, { kind: "delta", text: action.text });
          yield* Effect.yieldNow;

          return { op: "delta" as const, sent: true };
        })
      );
    case "alive":
      return labelTask(
        "runner.alive",
        Effect.gen(function* () {
          const r = currentRunner(app);

          if (r === undefined) return { op: "alive" as const, sent: false };
          yield* Queue.offer(r.cmds, { kind: "alive" });
          yield* Effect.yieldNow;

          return { op: "alive" as const, sent: true };
        })
      );
    case "finish":
      return labelTask(
        "runner.finish",
        Effect.gen(function* () {
          const r = currentRunner(app);

          if (r === undefined) return { op: "finish" as const, sent: false };
          yield* Queue.offer(r.cmds, { kind: "finish" });
          yield* Effect.yieldNow;

          return { op: "finish" as const, sent: true };
        })
      );
    case "fail":
      return labelTask(
        "runner.fail",
        Effect.gen(function* () {
          const r = currentRunner(app);

          if (r === undefined) return { op: "fail" as const, sent: false };
          yield* Queue.offer(r.cmds, { kind: "fail" });
          yield* Effect.yieldNow;

          return { op: "fail" as const, sent: true };
        })
      );
    case "stop":
      return labelTask(
        "aside.stop",
        Effect.gen(function* () {
          const entryId = app.answering.current(S1)?.entryId ?? app.lastEntryId;

          if (entryId === null) return { op: "stop" as const, ok: false };
          const res = yield* Effect.result(app.asides.stop(S1, entryId));

          return { op: "stop" as const, ok: Result.isSuccess(res) };
        })
      );
    case "clear":
      return labelTask(
        "aside.clear",
        Effect.result(app.asides.clear(S1)).pipe(
          Effect.map((res) => ({ op: "clear" as const, ok: Result.isSuccess(res) }))
        )
      );
    case "advance":
      return labelTask(
        "clock.advance",
        Effect.sync(() => {
          app.sched.advanceMs(action.ms);

          return { op: "advance" as const, ms: action.ms };
        })
      );
  }
};

const asideHost = host<App, Act, Reply, Snap>({
  async open() {
    const sched = new EffectStepScheduler(4);
    const scope = Effect.runSync(Scope.make());
    const traces = new Map<AsideEntryId, EntryTrace>();
    const runners: Array<ActiveRunner> = [];
    let latest: EntryTrace | undefined;

    const traceOf = (entryId: AsideEntryId): EntryTrace => {
      const existing = traces.get(entryId);

      if (existing !== undefined) return existing;

      const created: EntryTrace = {
        alias: `e${traces.size + 1}`,
        entryId,
        askedAtMs: sched.nowMs,
        signs: [],
        deltasBeforeEnd: "",
        deltasAfterEnd: 0,
        endings: [],
      };

      traces.set(entryId, created);
      latest = created;

      return created;
    };

    // Brackets the product's own clock read: an unfinished sign stays open to the end of time.
    const signOfLife = <A, E, R>(handle: ActiveRunner, send: Effect.Effect<A, E, R>) =>
      Effect.suspend(() => {
        const sign: Sign = { beforeMs: sched.nowMs, afterMs: Number.POSITIVE_INFINITY };

        handle.trace?.signs.push(sign);

        return Effect.tap(send, () => Effect.sync(() => (sign.afterMs = sched.nowMs)));
      });

    const runner: AsideRunner = (harness, _job, _cwd, progress, alive) =>
      labelTask(
        "aside.runner",
        Effect.gen(function* () {
          const cmds = yield* Queue.unbounded<RunnerCmd>();

          const handle: ActiveRunner = {
            alias: `r${runners.length + 1}`,
            cmds,
            trace: latest,
            done: false,
          };

          runners.push(handle);

          let written = "";

          return yield* Effect.gen(function* () {
            while (true) {
              const cmd = yield* Queue.take(cmds);

              if (cmd.kind === "delta") {
                written += cmd.text;
                yield* signOfLife(handle, progress(cmd.text));
              } else if (cmd.kind === "alive") {
                yield* signOfLife(handle, alive);
              } else if (cmd.kind === "finish") {
                return written;
              } else {
                return yield* new HarnessError({ harness, message: "runner failed" });
              }
            }
          }).pipe(Effect.ensuring(Effect.sync(() => (handle.done = true))));
        })
      );

    const wrappedStore = Layer.effect(
      EventStore,
      Effect.gen(function* () {
        const inner = yield* EventStore;

        return EventStore.of({
          ...inner,
          commit: (options) =>
            inner.commit({
              ...options,
              decide: (model) =>
                options.decide(model).pipe(
                  Effect.tap((events) =>
                    Effect.sync(() => {
                      for (const ev of events) {
                        if (Predicate.isTagged(ev, "AsideAsked")) {
                          traceOf(ev.entryId);
                        } else if (
                          Predicate.isTagged(ev, "AsideAnswered") ||
                          Predicate.isTagged(ev, "AsideStopped") ||
                          Predicate.isTagged(ev, "AsideFailed")
                        ) {
                          traceOf(ev.entryId).endings.push({
                            tag: ev._tag,
                            answer: ev.answer,
                            error: Predicate.isTagged(ev, "AsideFailed") ? ev.error : null,
                            endedAtMs: Date.parse(ev.endedAt),
                          });
                        }
                      }
                    })
                  )
                ),
            }),
          publishEphemeral: (item) =>
            Effect.sync(() => {
              if (Predicate.isTagged(item, "AsideDelta")) {
                const trace = traceOf(item.entryId);

                if (trace.endings.length === 0) {
                  trace.deltasBeforeEnd = applyAsideDelta(
                    trace.deltasBeforeEnd,
                    item.offset,
                    item.text
                  );
                } else {
                  trace.deltasAfterEnd++;
                }
              }
            }).pipe(Effect.andThen(inner.publishEphemeral(item))),
        });
      })
    ).pipe(Layer.provide(EventStore.layerSqlite(":memory:")));

    const layer = Asides.layerWith({
      runner,
      settings: Effect.succeed(SuggestedReplySettings.make({ enabled: false })),
      timeout: `${TIMEOUT_MS} millis`,
      silence: `${SILENCE_MS} millis`,
    }).pipe(
      Layer.provideMerge(wrappedStore),
      Layer.provideMerge(AsideAnswering.layer),
      Layer.provide(
        Layer.succeed(Availability)(
          Availability.of({
            get: () => Effect.succeed(report("codex")),
            changes: Stream.empty,
          })
        )
      )
    );

    const built = await sched.run(
      Effect.gen(function* () {
        const builtCtx = yield* Layer.buildWithScope(layer, scope);
        const store = Context.get(builtCtx, EventStore);
        yield* seedSession(store);

        return {
          asides: Context.get(builtCtx, Asides),
          store,
          answering: Context.get(builtCtx, AsideAnswering),
        };
      })
    );

    return {
      sched,
      scope,
      asides: built.asides,
      store: built.store,
      answering: built.answering,
      traces,
      traceOf,
      runners,
      lastEntryId: null,
    };
  },
  scheduler: (app) => app.sched,
  async settle(app) {
    // Wait for scratch mkdtemp/rm promises so newly started runners are ready and ended ones reaped.
    await app.sched.settle(() => {
      const hasAnswering = app.answering.size() > 0;
      const hasActive = currentRunner(app) !== undefined;
      const inFlight = Effect.runSync(app.asides.inFlight);

      if (hasAnswering && !hasActive) return false;

      if (!hasAnswering && !hasActive && inFlight > 0) return false;

      return true;
    });
  },
  act: (app, action) => app.sched.run(runAction(app, action)),
  round: (app, actions) =>
    app.sched.run(Effect.forEach(actions, (a) => runAction(app, a), { concurrency: "unbounded" })),
  async observe(app) {
    const model = await app.sched.run(app.store.model);
    const record = model.sessions.get(S1);
    const allAsides = record === undefined ? [] : asidesOf(record);

    const answeringCount = allAsides
      .flatMap((a) => a.entries)
      .filter((e) => e.status === "answering").length;

    const inFlight = await app.sched.run(app.asides.inFlight);

    return {
      answeringCount,
      hasActiveRunner: currentRunner(app) !== undefined,
      inFlight,
      answeringMapSize: app.answering.size(),
      traces: [...app.traces.values()].map((t) => ({
        alias: t.alias,
        sinceAskedMs: t.endings[0] === undefined ? null : t.endings[0].endedAtMs - t.askedAtMs,
        longestQuietMs: longestQuiet(t),
        deltasBeforeEnd: t.deltasBeforeEnd,
        deltasAfterEnd: t.deltasAfterEnd,
        endings: t.endings,
      })),
    };
  },
  async close(app) {
    for (const r of app.runners) {
      if (!r.done) Queue.offerUnsafe(r.cmds, { kind: "finish" });
    }

    await app.sched.run(Scope.close(app.scope, Exit.void)).catch(() => {});
    app.sched.teardown();
  },
});

export default test<Act, Record<string, never>, { aside: typeof asideHost }>({
  id: "aside-service",
  maxSteps: 12,
  concurrency: 2,
  hosts: { aside: asideHost },
  state: () => ({}),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.aside;

    if (snap.answeringCount === 0 && !snap.hasActiveRunner) {
      return [choice<Act>({ op: "ask" }, 3), choice<Act>({ op: "clear" }, 1)];
    }

    return [
      choice<Act>({ op: "delta", text: "A" }, 3),
      choice<Act>({ op: "delta", text: "B" }, 2),
      choice<Act>({ op: "alive" }, 2),
      choice<Act>({ op: "finish" }, 2),
      choice<Act>({ op: "fail" }, 1),
      choice<Act>({ op: "stop" }, 3),
      choice<Act>({ op: "clear" }, 2),
      choice<Act>({ op: "advance", ms: 30 }, 3),
      choice<Act>({ op: "advance", ms: 60 }, 1),
      choice<Act>({ op: "advance", ms: 130 }, 1),
      choice<Act>({ op: "ask" }, 1),
    ];
  },
  act(w, a) {
    w.hosts.aside.send(a);
  },
  check(w) {
    const snap = w.snapshots.aside;

    assert(
      snap.answeringCount <= 1,
      "at-most-one-answering-per-session",
      `answeringCount=${snap.answeringCount}`
    );

    for (const trace of snap.traces) {
      assert(
        trace.endings.length <= 1,
        "at-most-one-ending-per-entry",
        `${trace.alias} ended ${trace.endings.length} times: ${trace.endings.map((e) => e.tag).join(",")}`
      );

      assert(
        trace.deltasAfterEnd === 0,
        "no-deltas-after-ending",
        `${trace.alias} published ${trace.deltasAfterEnd} deltas after ending`
      );

      const ending = trace.endings[0];

      if (ending === undefined) continue;
      expect(ending.answer, "recorded-answer-equals-published-deltas").toEqual(
        trace.deltasBeforeEnd
      );

      if (ending.error === WENT_SILENT) {
        assert(
          (trace.longestQuietMs ?? 0) >= SILENCE_MS,
          "silence-only-after-a-quiet-stretch",
          `${trace.alias} cut as silent with at most ${trace.longestQuietMs} ms without a sign of life`
        );
      }

      if (ending.error === TIMED_OUT) {
        assert(
          (trace.sinceAskedMs ?? 0) >= TIMEOUT_MS,
          "timeout-only-after-the-limit",
          `${trace.alias} timed out ${trace.sinceAskedMs} ms after it was asked`
        );
      }
    }

    if (snap.answeringCount === 0 && !snap.hasActiveRunner) {
      expect(snap.inFlight, "in-flight-returns-to-zero").toEqual(0);
      expect(snap.answeringMapSize, "answering-map-empty-when-idle").toEqual(0);
    }
  },
});
