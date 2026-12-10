import {
  BYTE_STREAM_WINDOW_BYTES,
  BlobId,
  type BrowserHostItem,
  type ByteStreamId,
  SessionId,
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
  Predicate,
  Result,
  Scheduler,
  Scope,
  Stream,
} from "effect";
import type { HostPresence } from "../presence/index.ts";
import type { BlobChannel } from "../services.ts";
import { BrowserHosting } from "./hosting.ts";
import { ByteStreamQuota } from "./quota.ts";

type ConnId = 1 | 2;

type SessKey = "s1" | "s2";

const SESSIONS: Record<SessKey, SessionId> = {
  s1: SessionId.make("s1"),
  s2: SessionId.make("s2"),
};

const TaskLabel = Context.Reference<string | null>("polaris/tear/browser/TaskLabel", {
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
  private nowMs = 1_700_000_000_000;
  private nextDispatcher = 0;
  private nextSleep = 0;
  private readonly maxOps: number;
  readonly runtimeContext: Context.Context<never>;

  constructor(maxOps = 3) {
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

    for (let spins = 0; !done && spins < 200; spins++) {
      this.pumpSync();

      if (done) break;
      await Promise.resolve();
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

  async settle() {
    for (let i = 0; i < 6; i++) {
      this.pumpSync();
      await Promise.resolve();
    }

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

type Act =
  | { op: "register"; conn: ConnId }
  | { op: "unregister"; conn: ConnId }
  | { op: "claim"; conn: ConnId; session: SessKey }
  | { op: "release"; conn: ConnId; session: SessKey }
  | { op: "open"; session: SessKey }
  | { op: "accept"; conn: ConnId }
  | { op: "closeClient"; conn: ConnId }
  | { op: "closeCaller" }
  | { op: "advance"; ms: number };

type Reply =
  | { op: "register"; conn: ConnId }
  | { op: "unregister"; conn: ConnId; had: boolean }
  | { op: "claim"; conn: ConnId; session: SessKey; ok: boolean; err?: string }
  | { op: "release"; conn: ConnId; session: SessKey }
  | { op: "open"; session: SessKey; callId: number }
  | { op: "accept"; conn: ConnId; ok: boolean; err?: string }
  | { op: "closeClient"; conn: ConnId; ok: boolean }
  | { op: "closeCaller"; ok: boolean }
  | { op: "advance"; ms: number };

interface OfferedStream {
  readonly alias: string;
  readonly streamId: ByteStreamId;
  readonly conn: ConnId;
  readonly regId: number;
  readonly session: SessKey;
  status: "pending" | "open" | "closed";
  closeReason?: string;
}

interface OpenCall {
  readonly callId: number;
  readonly session: SessKey;
  readonly scope: Scope.Closeable;
  fiber: Fiber.Fiber<unknown, unknown> | null;
  status: "pending" | "open" | "refused" | "no-host" | "closed";
  scopeClosed: boolean;
}

interface ConnHandle {
  readonly regId: number;
  readonly conn: ConnId;
  readonly scope: Scope.Closeable;
  closed: boolean;
  itemsEnded: boolean;
}

interface ClaimCall {
  readonly conn: ConnId;
  done: boolean;
}

interface Snap {
  readonly registered: ReadonlyArray<ConnId>;
  readonly liveStreamsPerConn: Record<ConnId, number>;
  /** Registrations the test closed whose items the product never ended. */
  readonly unendedAfterUnregister: number;
  readonly pendingClaims: Record<ConnId, number>;
  readonly awaitingClaims: Record<ConnId, number>;
  readonly currentHost: Record<SessKey, ConnId | null>;
  readonly quota: Record<ConnId, number>;
  readonly activeStreams: ReadonlyArray<{
    readonly alias: string;
    readonly conn: ConnId;
    readonly session: SessKey;
    readonly status: "pending" | "open";
  }>;
  readonly pendingOpens: number;
  readonly openCalls: number;
  readonly unsettledAfterClose: number;
}

interface App {
  readonly sched: EffectStepScheduler;
  readonly hosting: BrowserHosting["Service"];
  readonly quota: ByteStreamQuota["Service"];
  readonly conns: Map<ConnId, Array<ConnHandle>>;
  readonly streams: Map<ByteStreamId, OfferedStream>;
  readonly opens: Array<OpenCall>;
  readonly claimFibers: Array<Fiber.Fiber<unknown, unknown>>;
  readonly claims: Array<ClaimCall>;
  nextRegId: number;
  nextBlob: number;
  nextStreamAlias: number;
  nextCallId: number;
}

const fakePresence = (): HostPresence["Service"] => ({
  report: () => 0,
  disconnect: () => {},
  present: () => false,
  lastPresentAt: () => null,
  watch: () => () => {},
});

const makeFakeBlobs = (app: { nextBlob: number }): BlobChannel["Service"] => ({
  offer: () => Effect.sync(() => BlobId.make(`blob-${++app.nextBlob}`)),
  take: () => Effect.die("takeStream only"),
  takeStream: () => Stream.never,
});

const sessKeyOf = (id: SessionId): SessKey => (id === SESSIONS.s1 ? "s1" : "s2");

const registerConn = (app: App, conn: ConnId): Effect.Effect<Reply> =>
  labelTask(
    `browser.register.${conn}`,
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      const regId = ++app.nextRegId;
      const handle: ConnHandle = { regId, conn, scope, closed: false, itemsEnded: false };
      const list = app.conns.get(conn) ?? [];
      list.push(handle);
      app.conns.set(conn, list);

      const items = yield* app.hosting
        .register(conn, makeFakeBlobs(app))
        .pipe(Scope.provide(scope));

      yield* Stream.runForEach(items, (item: BrowserHostItem) =>
        Effect.sync(() => {
          if (Predicate.isTagged(item, "Open")) {
            app.streams.set(item.streamId, {
              alias: `st${++app.nextStreamAlias}`,
              streamId: item.streamId,
              conn,
              regId,
              session: sessKeyOf(item.sessionId),
              status: "pending",
            });
          } else if (Predicate.isTagged(item, "Close")) {
            const st = app.streams.get(item.streamId);

            if (st !== undefined) {
              st.status = "closed";
              st.closeReason = item.reason;
            }
          }
        })
      ).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            handle.itemsEnded = true;

            for (const st of app.streams.values()) {
              if (st.regId === regId && st.status !== "closed") {
                st.status = "closed";
                st.closeReason = "unregistered";
              }
            }
          })
        ),
        // Detached: it ends only when the product ends the registration's items.
        Effect.forkDetach
      );

      return { op: "register" as const, conn };
    })
  );

const unregisterConn = (app: App, conn: ConnId): Effect.Effect<Reply> =>
  labelTask(
    `browser.unregister.${conn}`,
    Effect.gen(function* () {
      const list = app.conns.get(conn);

      if (list === undefined || list.every((h) => h.closed)) {
        return { op: "unregister" as const, conn, had: false };
      }

      // Only the scope closes here: the product must end the items, which closes the streams.
      for (const handle of list) {
        if (handle.closed) continue;
        handle.closed = true;
        yield* Scope.close(handle.scope, Exit.void);
      }

      return { op: "unregister" as const, conn, had: true };
    })
  );

const runAction = (app: App, action: Act): Effect.Effect<Reply> => {
  switch (action.op) {
    case "register":
      return registerConn(app, action.conn);
    case "unregister":
      return unregisterConn(app, action.conn);
    case "claim":
      return labelTask(
        `browser.claim.${action.conn}.${action.session}`,
        Effect.gen(function* () {
          const call: ClaimCall = { conn: action.conn, done: false };

          app.claims.push(call);

          const fiber = yield* labelTask(
            `browser.claim.fiber.${action.conn}.${action.session}`,
            Effect.result(app.hosting.claim(action.conn, SESSIONS[action.session])).pipe(
              Effect.ensuring(Effect.sync(() => (call.done = true)))
            )
          ).pipe(Effect.forkDetach);

          app.claimFibers.push(fiber);
          yield* Effect.yieldNow;

          return { op: "claim" as const, conn: action.conn, session: action.session, ok: true };
        })
      );
    case "release":
      return labelTask(
        `browser.release.${action.conn}.${action.session}`,
        app.hosting
          .release(action.conn, SESSIONS[action.session])
          .pipe(Effect.as({ op: "release" as const, conn: action.conn, session: action.session }))
      );
    case "open":
      return labelTask(
        `browser.open.${action.session}`,
        Effect.gen(function* () {
          const scope = yield* Scope.make();
          const callId = ++app.nextCallId;

          const call: OpenCall = {
            callId,
            session: action.session,
            scope,
            fiber: null,
            status: "pending",
            scopeClosed: false,
          };

          call.fiber = yield* labelTask(
            `browser.open.fiber.${callId}`,
            Effect.result(
              app.hosting.open(SESSIONS[action.session], "cdp").pipe(Scope.provide(scope))
            ).pipe(
              Effect.tap((res) =>
                Effect.sync(() => {
                  if (Result.isSuccess(res)) {
                    call.status = "open";
                  } else if (Predicate.isTagged(res.failure, "NoDesktopApp")) {
                    call.status = "no-host";
                  } else {
                    call.status = "refused";
                  }
                })
              ),
              Effect.onInterrupt(() =>
                Effect.sync(() => {
                  call.status = "closed";
                })
              )
            )
          ).pipe(Effect.forkDetach);

          app.opens.push(call);
          yield* Effect.yieldNow;

          return { op: "open" as const, session: action.session, callId };
        })
      );
    case "accept":
      return labelTask(
        `browser.accept.${action.conn}`,
        Effect.gen(function* () {
          const target = [...app.streams.values()].find(
            (st) => st.conn === action.conn && st.status === "pending"
          );

          if (target === undefined) return { op: "accept" as const, conn: action.conn, ok: false };

          const res = yield* Effect.result(
            app.hosting.accept(
              action.conn,
              target.streamId,
              BlobId.make(`up-${++app.nextBlob}`),
              BYTE_STREAM_WINDOW_BYTES
            )
          );

          if (Result.isFailure(res)) {
            return {
              op: "accept" as const,
              conn: action.conn,
              ok: false,
              err: res.failure._tag,
            };
          }

          if (target.status === "pending") target.status = "open";

          return { op: "accept" as const, conn: action.conn, ok: true };
        })
      );
    case "closeClient":
      return labelTask(
        `browser.close.${action.conn}`,
        Effect.gen(function* () {
          const target = [...app.streams.values()].find(
            (st) => st.conn === action.conn && st.status !== "closed"
          );

          if (target === undefined) {
            return { op: "closeClient" as const, conn: action.conn, ok: false };
          }

          const res = yield* Effect.result(
            app.hosting.close(action.conn, target.streamId, "closed")
          );

          if (Result.isSuccess(res)) {
            target.status = "closed";
            target.closeReason = "client-closed";
          }

          return { op: "closeClient" as const, conn: action.conn, ok: Result.isSuccess(res) };
        })
      );
    case "closeCaller":
      return labelTask(
        "browser.closeCaller",
        Effect.gen(function* () {
          const target = app.opens.find((c) => !c.scopeClosed);

          if (target === undefined) return { op: "closeCaller" as const, ok: false };
          target.scopeClosed = true;

          if (target.status === "pending" && target.fiber !== null) {
            yield* Fiber.interrupt(target.fiber);
          }

          yield* Scope.close(target.scope, Exit.void);
          target.status = "closed";

          return { op: "closeCaller" as const, ok: true };
        })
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

const hostingHost = host<App, Act, Reply, Snap>({
  open() {
    const sched = new EffectStepScheduler(3);
    const quota = ByteStreamQuota.make(3);
    const hosting = BrowserHosting.make(fakePresence(), quota, { acceptTimeout: "50 millis" });

    return {
      sched,
      hosting,
      quota,
      conns: new Map(),
      streams: new Map(),
      opens: [],
      claimFibers: [],
      claims: [],
      nextRegId: 0,
      nextBlob: 0,
      nextStreamAlias: 0,
      nextCallId: 0,
    };
  },
  scheduler: (app) => app.sched,
  act: (app, action) => app.sched.run(runAction(app, action)),
  round: (app, actions) =>
    app.sched.run(Effect.forEach(actions, (a) => runAction(app, a), { concurrency: "unbounded" })),
  async observe(app) {
    const currentOf = async (sess: SessKey): Promise<ConnId | null> => {
      const res = await app.sched.run(Effect.result(app.hosting.current(SESSIONS[sess])));

      if (Result.isFailure(res)) return null;

      if (res.success === 1) return 1;

      if (res.success === 2) return 2;

      return null;
    };

    const liveStreamsOf = (c: ConnId) =>
      (app.conns.get(c) ?? []).filter((h) => !h.itemsEnded).length;

    const pendingClaimsOf = (c: ConnId) =>
      app.claims.filter((call) => call.conn === c && !call.done).length;

    const unendedAfterUnregister = [...app.conns.values()]
      .flat()
      .filter((h) => h.closed && !h.itemsEnded).length;

    const registered = ([1, 2] as const).filter((c) => liveStreamsOf(c) > 0);

    const activeStreams = [...app.streams.values()].flatMap((st) =>
      st.status === "closed"
        ? []
        : [{ alias: st.alias, conn: st.conn, session: st.session, status: st.status }]
    );

    const pendingOpens = app.opens.filter((c) => c.status === "pending").length;
    const openCalls = app.opens.filter((c) => c.status === "open").length;

    const unsettledAfterClose =
      registered.length === 0 ? app.opens.filter((c) => c.status === "pending").length : 0;

    return {
      registered,
      liveStreamsPerConn: {
        1: liveStreamsOf(1),
        2: liveStreamsOf(2),
      },
      unendedAfterUnregister,
      pendingClaims: { 1: pendingClaimsOf(1), 2: pendingClaimsOf(2) },
      awaitingClaims: { 1: app.hosting.awaitingClaims(1), 2: app.hosting.awaitingClaims(2) },
      currentHost: {
        s1: await currentOf("s1"),
        s2: await currentOf("s2"),
      },
      quota: {
        1: app.quota.open(1),
        2: app.quota.open(2),
      },
      activeStreams,
      pendingOpens,
      openCalls,
      unsettledAfterClose,
    };
  },
  async close(app) {
    await app.sched
      .run(
        Effect.gen(function* () {
          for (const f of app.claimFibers) yield* Fiber.interrupt(f);

          for (const c of app.opens) {
            if (c.status === "pending" && c.fiber !== null) yield* Fiber.interrupt(c.fiber);

            if (!c.scopeClosed) yield* Scope.close(c.scope, Exit.void);
          }

          for (const list of app.conns.values()) {
            for (const h of list) {
              if (!h.closed) yield* Scope.close(h.scope, Exit.void);
            }
          }
        })
      )
      .catch(() => {});
    app.sched.teardown();
  },
});

const checkStreams = (snap: Snap) => {
  for (const st of snap.activeStreams) {
    assert(
      snap.registered.includes(st.conn),
      "stream-only-on-registered-host",
      `${st.alias} is ${st.status} on unregistered conn ${st.conn}`
    );

    expect(snap.currentHost[st.session], "streams-only-on-current-host").toEqual(st.conn);
  }
};

const checkQuota = (snap: Snap) => {
  for (const conn of [1, 2] as const) {
    const expected = snap.registered.includes(conn)
      ? snap.activeStreams.filter((st) => st.conn === conn).length
      : 0;

    expect(snap.quota[conn], "quota-matches-active-streams").toEqual(expected);
  }
};

const checkClaims = (snap: Snap) => {
  for (const conn of [1, 2] as const) {
    expect(snap.awaitingClaims[conn], "claim-waiters-match-pending-claims").toEqual(
      snap.pendingClaims[conn]
    );

    if (snap.registered.includes(conn)) {
      expect(snap.pendingClaims[conn], "claim-before-register-resumes-on-register").toEqual(0);
    }
  }
};

export default test<Act, Record<string, never>, { browser: typeof hostingHost }>({
  id: "browser-hosting",
  maxSteps: 12,
  concurrency: 2,
  hosts: { browser: hostingHost },
  state: () => ({}),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.browser;

    const out: Choice<Act>[] = [
      choice<Act>({ op: "register", conn: 1 }, snap.registered.includes(1) ? 1 : 3),
      choice<Act>({ op: "register", conn: 2 }, snap.registered.includes(2) ? 1 : 2),
      choice<Act>({ op: "open", session: "s1" }, 3),
    ];

    for (const conn of [1, 2] as const) {
      // A claim may race ahead of its connection's `browser.host`.
      out.push(choice<Act>({ op: "claim", conn, session: "s1" }, 2));

      if (!snap.registered.includes(conn)) continue;
      out.push(choice<Act>({ op: "release", conn, session: "s1" }, 1));
      out.push(choice<Act>({ op: "unregister", conn }, 2));
      out.push(choice<Act>({ op: "accept", conn }, 3));
      out.push(choice<Act>({ op: "closeClient", conn }, 1));
    }

    if (snap.pendingOpens > 0 || snap.openCalls > 0) {
      out.push(choice<Act>({ op: "closeCaller" }, 2));
    }

    if (
      snap.pendingOpens > 0 ||
      snap.openCalls > 0 ||
      snap.awaitingClaims[1] + snap.awaitingClaims[2] > 0
    ) {
      out.push(choice<Act>({ op: "advance", ms: 60 }, 2));
    }

    return out;
  },
  act(w, a) {
    w.hosts.browser.send(a);
  },
  check(w) {
    const snap = w.snapshots.browser;

    expect(snap.unendedAfterUnregister, "unregister-ends-registration-items").toEqual(0);

    for (const conn of [1, 2] as const) {
      assert(
        snap.liveStreamsPerConn[conn] <= 1,
        "at-most-one-live-registration-per-conn",
        `conn ${conn} has ${snap.liveStreamsPerConn[conn]} live registration streams`
      );
    }

    checkStreams(snap);
    checkQuota(snap);
    checkClaims(snap);
    expect(snap.unsettledAfterClose, "pending-accepts-settle-on-unregister").toEqual(0);
  },
});
