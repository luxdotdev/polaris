/**
 * The session a Review follows (19-1, 13) under interleavings: events and re-reads answered out of
 * order, reconnects, another session or Host opened, and unmounting between an ask and its answer.
 */
import { assert, choice, type Choice, host, test } from "@anomaly/tear/mbt";
import type { DaemonClient } from "@polaris/client/rpc";
import { DomainEvent, SessionId, type SessionStreamItem } from "@polaris/protocol";
import { Effect, Queue, Stream } from "effect";
import { event, request, snapshot, turn } from "../thread/daemon.testing.ts";
import {
  createSessionFeed,
  type Loaded,
  type SessionFeed,
  type SessionView,
} from "./followSession.ts";

type Opened = "host-a/s-1" | "host-a/s-2" | "host-b/s-1";

const OPENABLE: ReadonlyArray<Opened> = ["host-a/s-1", "host-a/s-2", "host-b/s-1"];

interface Read {
  readonly session: string;
  readonly version: number;
  answered: boolean;
  readonly answer: PromiseWithResolvers<SessionStreamItem>;
}

interface App {
  readonly sessions: SessionFeed;
  readonly reads: Read[];
  /** The Host's state: each event moves its session on a version. */
  readonly versions: Map<string, number>;
  push: ((item: SessionStreamItem) => void) | null;
  /** The live feed has not sent its Snapshot yet: the Host sends it first, then events. */
  fresh: boolean;
  syncing: boolean;
  client: DaemonClient | null;
  opened: Opened;
  away: boolean;
  /** The newest version shown since `opened` last changed: a re-read never goes back. */
  newest: number;
  wentBack: string | null;
  otherShown: string | null;
  snapshotSeen: boolean;
  disposed: { readonly at: Loaded<SessionView>; notified: boolean } | null;
}

type Act =
  | { readonly op: "snapshot" }
  | { readonly op: "event" }
  | { readonly op: "answer"; readonly index: number }
  | { readonly op: "away" }
  | { readonly op: "back" }
  | { readonly op: "open"; readonly opened: Opened }
  | { readonly op: "unmount" };

interface Snap {
  readonly opened: Opened;
  readonly away: boolean;
  readonly fresh: boolean;
  readonly unmounted: boolean;
  readonly shown: "loading" | "ready" | "failed";
  readonly pendingReads: ReadonlyArray<number>;
  readonly wentBack: string | null;
  readonly otherShown: string | null;
  readonly snapshotSeen: boolean;
  readonly frozen: boolean;
}

const parts = (opened: Opened) => {
  const [hostId = "", sessionId = ""] = opened.split("/");

  return { hostId, sessionId };
};

const changed = () => event(2, DomainEvent.cases.ApprovalRequested.make({ request: request() }));

/** The session as the Host has it now: its id, and its version in the title. */
const stateOf = (app: App, sessionId: string) =>
  snapshot([{ turn: turn(0) }], {
    id: SessionId.make(sessionId),
    title: `${parts(app.opened).hostId}/${sessionId}@${app.versions.get(sessionId) ?? 0}`,
  });

/** A client whose subscribes during `sync` are the live feed and whose later ones are re-reads. */
const clientOf = (app: App, hostId: string): DaemonClient => {
  const subscribeSession = ({ sessionId }: { readonly sessionId: SessionId }) => {
    if (app.syncing)
      return Stream.callback<SessionStreamItem>((queue) =>
        Effect.sync(() => {
          app.push = (item) => void Queue.offerUnsafe(queue, item);
        })
      );

    const read: Read = {
      session: `${hostId}/${sessionId}`,
      version: app.versions.get(sessionId) ?? 0,
      answered: false,
      answer: Promise.withResolvers(),
    };

    app.reads.push(read);

    return Stream.fromEffect(Effect.promise(() => read.answer.promise));
  };

  // SAFETY: followSession subscribes as a Stream (AsQueue false), which is what this returns.
  const feedOnly = { subscribeSession: subscribeSession as DaemonClient["subscribeSession"] };

  // SAFETY: followSession calls only subscribeSession; nothing else on the client is touched.
  return feedOnly as DaemonClient;
};

const sync = (app: App) => {
  const { hostId, sessionId } = parts(app.opened);

  app.syncing = true;
  app.sessions.sync(app.away ? null : app.client, hostId, sessionId);
  app.syncing = false;
};

/** Records what the Review shows: the session it belongs to, and whether it went back. */
const record = (app: App) => {
  if (app.disposed !== null) return;
  const { hostId, sessionId } = parts(app.opened);
  const shown = app.sessions.get(hostId, sessionId);

  if (shown.kind !== "ready") return;
  const [owner = "", version = "0"] = shown.value.session.title.split("@");

  if (owner !== app.opened) app.otherShown = `${owner} while ${app.opened} is open`;

  if (Number(version) < app.newest) app.wentBack = `v${version} after v${app.newest}`;
  app.newest = Math.max(app.newest, Number(version));
};

const open = (): App => {
  const app: App = {
    sessions: createSessionFeed(0),
    reads: [],
    versions: new Map(),
    push: null,
    fresh: true,
    syncing: false,
    client: null,
    opened: "host-a/s-1",
    away: false,
    newest: 0,
    wentBack: null,
    otherShown: null,
    snapshotSeen: false,
    disposed: null,
  };

  app.client = clientOf(app, "host-a");
  app.sessions.subscribe(() => {
    if (app.disposed !== null) app.disposed.notified = true;
    record(app);
  });
  sync(app);

  return app;
};

const settle = async () => {
  for (let i = 0; i < 3; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

const answerRead = (app: App, index: number) => {
  const read = app.reads[index];

  if (read === undefined || read.answered) return;
  read.answered = true;
  const [hostId = "", sessionId = ""] = read.session.split("/");

  read.answer.resolve(
    snapshot([{ turn: turn(0) }], {
      id: SessionId.make(sessionId),
      title: `${hostId}/${sessionId}@${read.version}`,
    })
  );
};

const onHost = (app: App, op: "snapshot" | "event") => {
  if (app.away || app.push === null) return;
  const { sessionId } = parts(app.opened);

  if (op === "event") {
    app.versions.set(sessionId, (app.versions.get(sessionId) ?? 0) + 1);
    app.push(changed());

    return;
  }

  app.fresh = false;
  app.snapshotSeen = true;
  app.push(stateOf(app, sessionId));
};

const reopen = (app: App, a: Extract<Act, { op: "away" | "back" | "open" }>) => {
  if (a.op === "away") app.away = true;

  if (a.op === "back") {
    app.away = false;
    app.client = clientOf(app, parts(app.opened).hostId);
  }

  if (a.op === "open" && a.opened !== app.opened) {
    const sameHost = parts(a.opened).hostId === parts(app.opened).hostId;

    app.opened = a.opened;
    app.newest = 0;
    app.snapshotSeen = false;

    if (!sameHost) app.client = clientOf(app, parts(a.opened).hostId);
  }

  app.push = null;
  app.fresh = true;
  sync(app);
};

const run = (app: App, a: Act) => {
  if (a.op === "answer") return answerRead(app, a.index);

  if (app.disposed !== null) return;

  if (a.op === "snapshot" || a.op === "event") return onHost(app, a.op);

  if (a.op === "unmount") {
    app.sessions.dispose();
    const { hostId, sessionId } = parts(app.opened);

    app.disposed = { at: app.sessions.get(hostId, sessionId), notified: false };

    return;
  }

  reopen(app, a);
};

const observe = (app: App): Snap => {
  const { hostId, sessionId } = parts(app.opened);

  return {
    opened: app.opened,
    away: app.away,
    fresh: app.fresh,
    unmounted: app.disposed !== null,
    shown: app.sessions.get(hostId, sessionId).kind,
    pendingReads: app.reads.flatMap((r, i) => (r.answered ? [] : [i])),
    wentBack: app.wentBack,
    otherShown: app.otherShown,
    snapshotSeen: app.snapshotSeen,
    frozen: app.disposed === null || !app.disposed.notified,
  };
};

const sessionHost = host<App, Act, null, Snap>({
  open,
  act: async (app, a) => {
    run(app, a);
    await settle();

    return null;
  },
  observe,
  close: (app) => app.sessions.dispose(),
});

export default test<Act, undefined, { session: typeof sessionHost }>({
  id: "mobile-review-session",
  maxSteps: 16,
  hosts: { session: sessionHost },
  choices(w): Choice<Act>[] {
    const s = w.snapshots.session;
    const list = s.pendingReads.map((index) => choice<Act>({ op: "answer", index }, 3));

    if (s.unmounted) return list;

    if (!s.away) list.push(choice<Act>({ op: s.fresh ? "snapshot" : "event" }, 3));
    list.push(choice<Act>({ op: s.away ? "back" : "away" }));

    for (const opened of OPENABLE)
      if (opened !== s.opened) list.push(choice<Act>({ op: "open", opened }));
    list.push(choice<Act>({ op: "unmount" }));

    return list;
  },
  act(w, a) {
    w.hosts.session.send(a);
  },
  check(w) {
    const s = w.snapshots.session;

    assert(s.frozen, "unmounted-sets-nothing", "an answer after unmount reached the Review");
    assert(s.otherShown === null, "only-the-open-session-shows", s.otherShown ?? "");
    assert(s.wentBack === null, "older-read-never-replaces-newer", s.wentBack ?? "");

    if (s.snapshotSeen && !s.unmounted)
      assert(s.shown === "ready", "followed-session-not-loading", `${s.opened}: ${s.shown}`);
  },
});
