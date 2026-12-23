import { SessionId } from "@polaris/protocol";
import { EffectStepScheduler } from "@polaris/protocol/tear-effect";
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import { Deferred, Effect, Exit, Scope } from "effect";
import { deliveryLanes } from "./lanes.ts";

const SESSIONS = ["lead", "navigator"] as const;

const CONCURRENCY = 3;

const KEYS = ["digest", "inputs", "watch"] as const;

type SessionKey = (typeof SESSIONS)[number];

type Act =
  /** `fails`: the job's first run fails, and the retry a second later succeeds. */
  | {
      readonly op: "submit";
      readonly session: SessionKey;
      readonly key: string;
      readonly fails: boolean;
    }
  /** The Session's Harness hangs, or answers again. */
  | { readonly op: "hang" | "answer"; readonly session: SessionKey }
  | { readonly op: "idle" }
  | { readonly op: "advance" };

interface LaneView {
  readonly session: SessionKey;
  readonly hung: boolean;
  readonly running: number;
  readonly mostAtOnce: number;
  /** Jobs waiting out the second before a retry. */
  readonly retrying: number;
  /** A retry is later than one step's concurrent advances explain. */
  readonly overdue: boolean;
  /** Submissions with no run of their key started since. */
  readonly owed: number;
  readonly outOfOrder: number;
}

interface Snap {
  readonly lanes: ReadonlyArray<LaneView>;
  readonly idleWaiting: number;
  readonly idleTooEarly: number;
}

class FakeSession {
  constructor(private readonly nowMs: () => number) {}

  hung: Deferred.Deferred<void> | null = null;
  running = 0;
  mostAtOnce = 0;
  retrying = 0;
  failedAt = 0;
  outOfOrder = 0;
  submitted = 0;
  /** Each key submitted and not started since, with the number of its first such submission. */
  readonly owed = new Map<string, number>();

  runs = 0;

  /** A run serves every submission of its key so far, and none submitted before it still waits. */
  started(key: string, submission: number) {
    this.owed.delete(key);

    if ([...this.owed.values()].some((other) => other < submission)) this.outOfOrder++;
  }

  /** The job of one submission of `key`, which is owed from now on. */
  job(key: string, fails: boolean) {
    const submission = ++this.submitted;
    let tries = 0;

    if (!this.owed.has(key)) this.owed.set(key, submission);

    return Effect.suspend(() => {
      if (tries++ === 0) this.started(key, submission);
      else this.retrying--;
      this.running++;
      this.runs++;
      this.mostAtOnce = Math.max(this.mostAtOnce, this.running);

      return Effect.yieldNow.pipe(
        Effect.andThen(
          Effect.suspend(() => (this.hung === null ? Effect.void : Deferred.await(this.hung)))
        ),
        Effect.andThen(
          Effect.suspend(() => {
            this.running--;

            if (!fails || tries > 1) return Effect.void;
            this.retrying++;
            this.failedAt = this.nowMs();

            return Effect.fail("The Harness did not open");
          })
        )
      );
    });
  }
}

interface App {
  readonly scheduler: EffectStepScheduler;
  readonly scope: Scope.Closeable;
  readonly lanes: ReturnType<typeof deliveryLanes>;
  readonly sessions: Record<SessionKey, FakeSession>;
  idleWaiting: number;
  idleTooEarly: number;
}

const perform = (app: App, action: Act): Effect.Effect<void> => {
  if (action.op === "advance") return Effect.sync(() => app.scheduler.advanceMs(1000));

  if (action.op === "idle")
    return Effect.suspend(() => {
      app.idleWaiting++;
      const sessions = Object.values(app.sessions);
      const before = sessions.flatMap((s) => (s.running > 0 ? [{ session: s, run: s.runs }] : []));

      return app.lanes.idle.pipe(
        Effect.andThen(
          Effect.sync(() => {
            app.idleWaiting--;

            if (before.some(({ session, run }) => session.running > 0 && session.runs === run))
              app.idleTooEarly++;
          })
        ),
        Effect.forkIn(app.scope),
        Effect.asVoid
      );
    });

  const session = app.sessions[action.session];

  if (action.op === "submit")
    return Effect.suspend(() =>
      app.lanes.submit(
        SessionId.make(action.session),
        action.key,
        session.job(action.key, action.fails)
      )
    );

  if (action.op === "hang")
    return Effect.sync(() => {
      session.hung ??= Deferred.makeUnsafe<void>();
    });

  return Effect.suspend(() => {
    const { hung } = session;
    session.hung = null;

    return hung === null ? Effect.void : Effect.asVoid(Deferred.succeed(hung, undefined));
  });
};

const daemon = host<App, Act, null, Snap>({
  open() {
    const scope = Scope.makeUnsafe();
    const scheduler = new EffectStepScheduler();
    const now = () => scheduler.nowMs();

    return {
      scheduler,
      scope,
      lanes: deliveryLanes(scope),
      sessions: { lead: new FakeSession(now), navigator: new FakeSession(now) },
      idleWaiting: 0,
      idleTooEarly: 0,
    };
  },
  scheduler: (app) => app.scheduler,
  async act(app, action) {
    await app.scheduler.run(perform(app, action));

    return null;
  },
  observe: (app) => ({
    lanes: SESSIONS.map((key) => {
      const { hung, running, mostAtOnce, retrying, failedAt, owed, outOfOrder } = app.sessions[key];

      return {
        session: key,
        hung: hung !== null,
        running,
        mostAtOnce,
        retrying,
        overdue: retrying > 0 && app.scheduler.nowMs() - failedAt > 1000 * CONCURRENCY,
        owed: owed.size,
        outOfOrder,
      };
    }),
    idleWaiting: app.idleWaiting,
    idleTooEarly: app.idleTooEarly,
  }),
  async close(app) {
    await app.scheduler.runNow(Scope.close(app.scope, Exit.void));
  },
});

const submissions: ReadonlyArray<Choice<Act>> = SESSIONS.flatMap((session) =>
  KEYS.flatMap((key) => [
    choice<Act>({ op: "submit", session, key, fails: false }, 3),
    choice<Act>({ op: "submit", session, key, fails: true }, 1),
  ])
);

export default test<Act, null, { daemon: typeof daemon }>({
  id: "constellation-delivery-lanes",
  maxSteps: 24,
  concurrency: CONCURRENCY,
  hosts: { daemon },
  state: () => null,
  choices: () => [
    ...submissions,
    ...SESSIONS.flatMap((session) => [
      choice<Act>({ op: "hang", session }, 3),
      choice<Act>({ op: "answer", session }, 3),
    ]),
    choice<Act>({ op: "idle" }, 2),
    choice<Act>({ op: "advance" }, 2),
  ],
  act(w, action) {
    w.hosts.daemon.send(action);
  },
  check(w) {
    const { lanes, idleWaiting, idleTooEarly } = w.snapshots.daemon;

    for (const lane of lanes) {
      expect(lane.mostAtOnce <= 1, "one-delivery-at-a-time-per-session").toEqual(true);
      expect(lane.outOfOrder, "deliveries-start-in-order").toEqual(0);
      expect(lane.overdue, "a-failed-delivery-is-tried-again").toEqual(false);
      assert(
        lane.running === 0 || lane.hung,
        "only-a-hung-harness-holds-its-lane",
        `${lane.session} still runs a job`
      );
      assert(
        lane.owed === 0 || lane.hung || lane.retrying > 0,
        "a-session-waits-only-for-its-own-harness",
        `${lane.session} has ${lane.owed} submissions no job served`
      );
    }

    const quiet = lanes.every(({ running, retrying, owed }) => running + retrying + owed === 0);

    expect(idleTooEarly, "idle-means-every-lane-ended").toEqual(0);
    assert(!quiet || idleWaiting === 0, "idle-wakes-once-quiet", "a waiter missed the last job");
  },
});
