/**
 * A Host's connection status (19-6) under interleavings: attempts that fail or hang, Retry now
 * while waiting or while an attempt is in flight, and close at any point.
 */
import { assert, choice, type Choice, host, test } from "@anomaly/tear/mbt";
import { ConnectFailure } from "@polaris/client/failures";
import { Effect } from "effect";
import { type HostConnection, type HostStatus, openHostConnection } from "./hostConnection.ts";

type Answer = "transient" | "attention";

interface App {
  readonly connection: HostConnection;
  /** Attempts waiting for the transport's answer, oldest first. */
  readonly pending: Array<PromiseWithResolvers<Answer>>;
  heard: HostStatus;
  closed: boolean;
  heardAfterClose: boolean;
}

type Act = { readonly op: "answer"; readonly answer: Answer } | { readonly op: "retry" | "close" };

interface Snap {
  readonly state: HostStatus["state"];
  readonly nextAttemptAt: number | null;
  readonly inFlight: boolean;
  readonly told: boolean;
  readonly closed: boolean;
  readonly heardAfterClose: boolean;
}

const failureOf = (answer: Answer) =>
  answer === "transient"
    ? new ConnectFailure({ kind: "transient", reason: "unreachable", detail: "no route" })
    : new ConnectFailure({ kind: "needs-attention", reason: "auth-failed", detail: "refused" });

const open = (): App => {
  const pending: App["pending"] = [];

  const connection = openHostConnection({
    hostId: "host-a",
    name: "Pi 4",
    // A backoff outlasts the trial, so only Retry now ends a wait.
    policy: { initialDelayMs: 600_000, jitter: 0 },
    transport: {
      route: "relay",
      open: Effect.suspend(() => {
        const answer = Promise.withResolvers<Answer>();

        pending.push(answer);

        return Effect.flatMap(
          Effect.promise(() => answer.promise),
          (a) => Effect.fail(failureOf(a))
        );
      }),
    },
  });

  const app: App = {
    connection,
    pending,
    heard: connection.status(),
    closed: false,
    heardAfterClose: false,
  };

  connection.subscribe(() => {
    if (app.closed) app.heardAfterClose = true;
    app.heard = connection.status();
  });

  return app;
};

const settle = async () => {
  for (let i = 0; i < 3; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

const run = async (app: App, a: Act) => {
  if (a.op === "answer") {
    app.pending.shift()?.resolve(a.answer);

    return;
  }

  if (a.op === "retry") {
    app.connection.retryNow();

    return;
  }

  app.closed = true;
  await app.connection.close();
};

const observe = (app: App): Snap => {
  const status = app.connection.status();

  return {
    state: status.state,
    nextAttemptAt: status.nextAttemptAt,
    inFlight: app.pending.length > 0,
    told: app.heard === status,
    closed: app.closed,
    heardAfterClose: app.heardAfterClose,
  };
};

const connectionHost = host<App, Act, null, Snap>({
  open,
  act: async (app, a) => {
    await run(app, a);
    await settle();

    return null;
  },
  observe,
  close: (app) => app.connection.close(),
});

export default test<Act, undefined, { connection: typeof connectionHost }>({
  id: "mobile-host-connection-status",
  maxSteps: 14,
  hosts: { connection: connectionHost },
  choices(w): Choice<Act>[] {
    const s = w.snapshots.connection;

    if (s.closed) return [];
    const list: Choice<Act>[] = [choice<Act>({ op: "retry" }, 2), choice<Act>({ op: "close" })];

    if (s.inFlight) {
      list.push(choice<Act>({ op: "answer", answer: "transient" }, 3));
      list.push(choice<Act>({ op: "answer", answer: "attention" }, 3));
    }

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

    if (s.inFlight)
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
