/**
 * A Host's connection status (19-6) under interleavings: attempts that fail, hang or connect,
 * Retry now while waiting or while an attempt is in flight, and close at any point. The app also
 * leaves, is suspended and comes back, also with a pong still on its way, and a live link dies in
 * silence (ADR 0167).
 */
import { assert, choice, type Choice, host, test } from "@anomaly/tear/mbt";
import { ConnectFailure } from "@polaris/client/failures";
import { Effect } from "effect";
import { type FakeDaemon, fakeDaemon } from "./fakeDaemon.testing.ts";
import {
  ALIVE_TIMEOUT_MS,
  type HostConnection,
  type HostStatus,
  openHostConnection,
  STALE_ATTEMPT_MS,
} from "./hostConnection.ts";

type Answer = "transient" | "attention" | "live";

const OFFLINE_AFTER_MS = 600_000;

interface Pending extends PromiseWithResolvers<Answer> {
  readonly since: number;
}

interface App {
  readonly connection: HostConnection;
  /** Attempts in flight that wait for the transport's answer, oldest first. */
  readonly pending: Array<Pending>;
  /** The Daemon behind the latest connection, and whether its link died. */
  daemon: { readonly fake: FakeDaemon; dead: boolean } | null;
  away: boolean;
  /** When the app last came to the front; it started there. */
  frontAt: number;
  /** When a dead link must have been given up, since the app came to the front. */
  deadUntil: number | null;
  /** What the latest coming to the front did wrong, or null. */
  misstep: string | null;
  /** Read Offline when the app last left: only then may it while away. */
  leftOffline: boolean;
  /** A connection that answers ended, by the epoch it had. */
  readonly liveEnded: Array<number>;
  liveEpoch: number | null;
  heard: HostStatus;
  closed: boolean;
  heardAfterClose: boolean;
  /** Moves `Date.now` on without running a timer, as a suspension does. */
  readonly sleep: (ms: number) => void;
  readonly restoreDate: () => void;
}

type Act =
  | { readonly op: "answer"; readonly answer: Answer }
  | { readonly op: "retry" | "close" | "leave" | "front" | "die" | "doze" }
  | { readonly op: "pass"; readonly ms: number };

interface Snap {
  readonly state: HostStatus["state"];
  readonly nextAttemptAt: number | null;
  readonly inFlight: number;
  readonly told: boolean;
  readonly closed: boolean;
  readonly heardAfterClose: boolean;
  readonly away: boolean;
  readonly linkDead: boolean;
  readonly frontFor: number;
  readonly misstep: string | null;
  readonly leftOffline: boolean;
  readonly liveEnded: number;
  readonly deadKept: boolean;
}

interface Daemons {
  latest: App["daemon"];
}

const failureOf = (answer: "transient" | "attention") =>
  answer === "transient"
    ? new ConnectFailure({ kind: "transient", reason: "unreachable", detail: "no route" })
    : new ConnectFailure({ kind: "needs-attention", reason: "auth-failed", detail: "refused" });

/** Longer than any wait but the backoffs. */
const DOZE_MS = 60_000;

const sleepingDate = () => {
  const { now } = Date;
  let slept = 0;

  Date.now = () => now() + slept;

  return {
    sleep: (ms: number) => {
      slept += ms;
    },
    restoreDate: () => {
      Date.now = now;
    },
  };
};

const open = (): App => {
  const date = sleepingDate();
  const pending: App["pending"] = [];
  const state = { away: false };
  const daemons: Daemons = { latest: null };

  const attempt = Effect.suspend(() => {
    const answer = { ...Promise.withResolvers<Answer>(), since: Date.now() };
    pending.push(answer);

    return Effect.promise(() => answer.promise).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          const at = pending.indexOf(answer);

          if (at >= 0) pending.splice(at, 1);
        })
      )
    );
  });

  const connection = openHostConnection({
    hostId: "host-a",
    name: "Pi 4",
    // A backoff outlasts any time that passes between two steps.
    policy: {
      initialDelayMs: 3_600_000,
      maxDelayMs: 3_600_000,
      offlineAfterMs: OFFLINE_AFTER_MS,
      offlineRetryMs: 3_600_000,
      jitter: 0,
    },
    isAway: () => state.away,
    transport: {
      route: "relay",
      open: Effect.flatMap(attempt, (answer) => {
        if (answer !== "live") return Effect.fail(failureOf(answer));
        const fake = fakeDaemon();
        daemons.latest = { fake, dead: false };

        return fake.open;
      }),
    },
  });

  const app: App = {
    connection,
    pending,
    get daemon() {
      return daemons.latest;
    },
    get away() {
      return state.away;
    },
    set away(away) {
      state.away = away;
    },
    frontAt: Date.now(),
    deadUntil: null,
    misstep: null,
    leftOffline: false,
    liveEnded: [],
    liveEpoch: null,
    heard: connection.status(),
    closed: false,
    heardAfterClose: false,
    ...date,
  };

  connection.subscribe(() => {
    if (app.closed) app.heardAfterClose = true;
    app.heard = connection.status();
    const epoch = connection.live()?.epoch ?? null;

    if (epoch === app.liveEpoch) return;

    if (app.liveEpoch !== null && app.daemon?.dead === false) app.liveEnded.push(app.liveEpoch);
    app.liveEpoch = epoch;
  });

  return app;
};

type Clock = { readonly advanceMs: (ms: number) => Promise<void> };

const settle = async (clock: Clock) => {
  for (let i = 0; i < 4; i++) await clock.advanceMs(1);
};

/** What a Host does as the app comes to the front, given its attempt then and now. */
const misstepOf = (app: App, before: Pending | undefined, wasManual: boolean): string | null => {
  const [now] = app.pending;

  if (app.closed || app.connection.live() !== null) return null;

  if (wasManual) return now === undefined ? null : "tried a Host only the user can fix";

  if (now === undefined) return "left a Host waiting";

  if (before === undefined) return null;
  const old = app.frontAt - before.since >= STALE_ATTEMPT_MS;

  if (old) return now === before ? "kept an attempt from before the suspension" : null;

  return now === before ? null : "gave up a fresh attempt";
};

const comeToFront = async (app: App, clock: Clock) => {
  app.away = false;
  app.frontAt = Date.now();
  const [before] = app.pending;
  // The model's only failure that needs attention is one only the user can fix.
  const wasManual = app.connection.status().state === "needs-attention";
  app.connection.checkAlive();
  await settle(clock);
  app.misstep = misstepOf(app, before, wasManual);

  if (app.daemon?.dead === true && app.liveEpoch !== null)
    app.deadUntil ??= Date.now() + ALIVE_TIMEOUT_MS;
};

const leave = (app: App) => {
  app.away = true;
  app.leftOffline = app.connection.status().state === "offline";
  app.deadUntil = null;
};

/**
 * A glance at the app, suspended before the Host's pong is there. Waking, the timers that fell due
 * end first; then the app is told it is at the front, and only then the pong is read.
 */
const doze = async (app: App, clock: Clock) => {
  app.daemon?.fake.hold();
  app.connection.checkAlive();
  leave(app);
  app.sleep(DOZE_MS);
  await clock.advanceMs(ALIVE_TIMEOUT_MS);
  await comeToFront(app, clock);
  app.daemon?.fake.release();
};

const run = async (app: App, a: Act, clock: Clock): Promise<void> => {
  app.misstep = null;

  switch (a.op) {
    case "answer":
      app.pending[0]?.resolve(a.answer);
      break;
    case "retry":
      app.connection.retryNow();
      break;
    case "leave":
      leave(app);
      break;
    case "front":
      await comeToFront(app, clock);
      break;
    case "doze":
      await doze(app, clock);
      break;
    case "die":
      if (app.daemon === null) break;
      app.daemon.dead = true;
      app.daemon.fake.die();
      break;
    case "pass":
      await clock.advanceMs(a.ms);
      break;
    case "close":
      app.closed = true;
      await app.connection.close();
      break;
  }
};

const observe = (app: App): Snap => {
  const status = app.connection.status();
  const linkDead = app.daemon?.dead === true && app.liveEpoch !== null;

  if (!linkDead) app.deadUntil = null;

  return {
    state: status.state,
    nextAttemptAt: status.nextAttemptAt,
    inFlight: app.pending.length,
    told: app.heard === status,
    closed: app.closed,
    heardAfterClose: app.heardAfterClose,
    away: app.away,
    linkDead,
    frontFor: Date.now() - app.frontAt,
    misstep: app.misstep,
    leftOffline: app.leftOffline,
    liveEnded: app.liveEnded.length,
    deadKept: app.deadUntil !== null && Date.now() > app.deadUntil + 10,
  };
};

const connectionHost = host<App, Act, null, Snap>({
  clock: "virtual",
  open,
  act: async (app, a, { clock }) => {
    if (clock === undefined) throw new Error("the model runs on the virtual clock");
    await run(app, a, clock);
    await settle(clock);

    return null;
  },
  observe,
  close: async (app) => {
    await app.connection.close();
    app.restoreDate();
  },
});

export default test<Act, undefined, { connection: typeof connectionHost }>({
  id: "mobile-host-connection-status",
  maxSteps: 16,
  hosts: { connection: connectionHost },
  choices(w): Choice<Act>[] {
    const s = w.snapshots.connection;

    if (s.closed) return [];

    const list: Choice<Act>[] = [
      choice<Act>({ op: "retry" }, 2),
      choice<Act>({ op: "close" }),
      choice<Act>({ op: "front" }, 4),
      choice<Act>({ op: "leave" }, 2),
      choice<Act>({ op: "doze" }, 2),
      choice<Act>({ op: "pass", ms: ALIVE_TIMEOUT_MS + 100 }, 2),
      choice<Act>({ op: "pass", ms: OFFLINE_AFTER_MS }, 2),
    ];

    if (s.inFlight > 0) {
      list.push(choice<Act>({ op: "answer", answer: "transient" }, 3));
      list.push(choice<Act>({ op: "answer", answer: "attention" }, 2));
      list.push(choice<Act>({ op: "answer", answer: "live" }, 3));
    }

    if (s.state === "connected") list.push(choice<Act>({ op: "die" }, 3));

    return list;
  },
  act(w, a) {
    w.hosts.connection.send(a);
  },
  check(w) {
    const s = w.snapshots.connection;

    assert(!s.heardAfterClose, "closed-connection-tells-no-one", "a listener heard after close");

    if (s.closed) return;
    assert(s.told, "every-change-is-told", `subscribers missed ${s.state}/${s.nextAttemptAt}`);
    assert(s.misstep === null, "the-front-tries-every-host", `it ${s.misstep}`);
    assert(
      !s.away || s.state !== "offline" || s.leftOffline,
      "a-failure-while-away-is-not-offline",
      "gave up in the background"
    );
    assert(s.inFlight <= 1, "one-attempt-at-a-time", `${s.inFlight} attempts in flight`);
    assert(s.liveEnded === 0, "a-live-connection-is-kept", `${s.liveEnded} live ones ended`);
    assert(!s.deadKept, "a-dead-link-is-given-up", "still connected over a dead link");
    assert(
      s.state !== "offline" || s.frontFor >= OFFLINE_AFTER_MS,
      "time-away-is-not-failing-time",
      `gave up ${s.frontFor} ms after coming to the front`
    );

    if (s.state === "connected") return;

    if (s.inFlight > 0)
      assert(
        s.state === "reconnecting" && s.nextAttemptAt === null,
        "attempt-in-flight-reads-reconnecting",
        `${s.state}, next attempt at ${s.nextAttemptAt}`
      );
    else
      assert(
        s.nextAttemptAt !== null || s.state === "needs-attention",
        "waiting-says-until-when",
        `${s.state} with no attempt and no countdown`
      );
  },
});
