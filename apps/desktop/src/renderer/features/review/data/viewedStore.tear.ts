import { choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import type { Result } from "../../../../shared/api.ts";
import { standInBridge } from "../../bridge.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { emptyBook, pullFileViewed } from "../model/viewed.ts";
import {
  checkPending,
  initialRound,
  noteReply,
  noteSent,
  pendingValues,
  type MarkEvent,
  type RoundState,
} from "./viewedModel.testing.ts";
import { markPull, pendingKey, settlePull, viewedStore, type PullFileRef } from "./viewedStore.ts";

const PULL_ID = "PR_7";

const PATH = "src/serve.ts";

const REF = {
  pull: { repo: { owner: "acme", name: "atlas" }, number: 7 },
  pullId: PULL_ID,
  path: PATH,
} as const;

type Ack = Result<{ readonly revision: number }>;

interface PendingCall {
  readonly id: number;
  readonly viewed: boolean;
  readonly resolve: (result: Ack) => void;
  readonly done: Promise<boolean>;
}

/** A detail fetch: stamped and read from GitHub when it starts, delivered later. */
interface Fetched {
  readonly rev: number;
  readonly viewed: boolean;
}

interface ViewedApp {
  readonly ref: PullFileRef;
  remote: boolean;
  observedRemote: boolean;
  nextId: number;
  fetches: number;
  fetched: Fetched[];
  inFlight: PendingCall[];
  pendingResolve: ((result: Ack) => void) | null;
}

type Act =
  | { op: "click"; viewed: boolean }
  | { op: "answer"; index: number; ok: boolean }
  | { op: "settle" }
  | { op: "fetch" }
  | { op: "deliver"; index: number };

type Reply =
  | { kind: "clicked"; id: number; viewed: boolean }
  | { kind: "answered"; id: number; ok: boolean; stamp: number }
  | { kind: "settled"; rev: number; remote: boolean }
  | { kind: "fetched" }
  | { kind: "stale" };

interface Snap {
  pending: boolean | null;
  /** What the Review shows, through the same `pullFileViewed` the file list uses. */
  shown: boolean;
  observedRemote: boolean;
  inFlightIds: number[];
  fetched: number;
}

let nextTrial = 0;

/** A fetched detail reaches the renderer: it shows its Viewed state and settles marks. */
const deliver = (app: ViewedApp, fetched: Fetched): Reply => {
  app.observedRemote = fetched.viewed;
  settlePull(app.ref.pullId, fetched.rev, () => fetched.viewed);

  return { kind: "settled", rev: fetched.rev, remote: fetched.viewed };
};

const viewed = host<ViewedApp, Act, Reply, Snap>({
  open() {
    viewedStore.setState({ book: emptyBook, pending: new Map() });

    const pullId = `PR_${++nextTrial}`;

    const app: ViewedApp = {
      ref: { ...REF, pullId },
      remote: false,
      observedRemote: false,
      nextId: 0,
      fetches: 0,
      fetched: [],
      inFlight: [],
      pendingResolve: null,
    };

    const bridge = installFakeBridge();

    bridge.answer(
      "github.files.setViewed",
      () =>
        new Promise<Ack>((resolve) => {
          app.pendingResolve = resolve;
        })
    );

    return app;
  },
  async act(app, a) {
    if (a.op === "click") {
      app.pendingResolve = null;
      const id = ++app.nextId;
      const done = markPull(app.ref, a.viewed);
      const resolve = app.pendingResolve;

      if (resolve !== null) app.inFlight.push({ id, viewed: a.viewed, resolve, done });

      return { kind: "clicked", id, viewed: a.viewed };
    }

    if (a.op === "fetch") {
      app.fetched.push({ rev: ++app.fetches, viewed: app.remote });

      return { kind: "fetched" };
    }

    if (a.op === "settle") return deliver(app, { rev: ++app.fetches, viewed: app.remote });

    if (a.op === "deliver") {
      const [fetched] = app.fetched.splice(a.index, 1);

      return fetched === undefined ? { kind: "stale" } : deliver(app, fetched);
    }

    const call = app.inFlight[a.index];

    if (call === undefined) return { kind: "stale" };
    app.inFlight.splice(a.index, 1);

    const stamp = app.fetches;

    if (a.ok) {
      app.remote = call.viewed;
      call.resolve({ ok: true, value: { revision: app.fetches } });
    } else {
      call.resolve({ ok: false, error: { code: "GitHubError", message: "refused" } });
    }

    await call.done;

    return { kind: "answered", id: call.id, ok: a.ok, stamp };
  },
  observe(app) {
    const pending =
      viewedStore.getState().pending.get(pendingKey(app.ref.pullId, app.ref.path)) ?? null;

    return {
      pending,
      shown:
        pullFileViewed(app.observedRemote ? "viewed" : "unviewed", pending ?? undefined) ===
        "viewed",
      observedRemote: app.observedRemote,
      inFlightIds: app.inFlight.map((call) => call.id),
      fetched: app.fetched.length,
    };
  },
  async close(app) {
    for (const call of app.inFlight.splice(0)) {
      call.resolve({ ok: true, value: { revision: app.fetches } });
      await call.done;
    }

    standInBridge(null);
    viewedStore.setState({ book: emptyBook, pending: new Map() });
  },
});

const eventOf = (r: Reply): MarkEvent => {
  switch (r.kind) {
    case "clicked":
      return { kind: "click", id: r.id, viewed: r.viewed };
    case "answered":
      return { kind: "markDone", id: r.id, ok: r.ok, stamp: r.stamp };
    case "settled":
      return { kind: "detail", rev: r.rev, viewed: r.remote, ordered: false };
    case "fetched":
    case "stale":
      return { kind: "none" };
  }
};

export default test<Act, RoundState, { viewed: typeof viewed }>({
  id: "review-viewed-store",
  maxSteps: 12,
  concurrency: 2,
  hosts: { viewed },
  state: initialRound,
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [
      choice<Act>({ op: "click", viewed: true }, 2),
      choice<Act>({ op: "click", viewed: false }, 2),
      choice<Act>({ op: "settle" }, 2),
      choice<Act>({ op: "fetch" }),
    ];

    for (let index = 0; index < w.snapshots.viewed.fetched; index++)
      out.push(choice<Act>({ op: "deliver", index }));

    for (let index = 0; index < w.snapshots.viewed.inFlightIds.length; index++) {
      out.push(choice<Act>({ op: "answer", index, ok: true }, 2));
      out.push(choice<Act>({ op: "answer", index, ok: false }, 2));
    }

    return out;
  },
  act(w, a) {
    noteSent(w.state);
    w.hosts.viewed.send(a);
  },
  reply(w, _sent, raw) {
    // SAFETY: the host's Reply union matches every return value of viewed.act.
    noteReply(w.state, eventOf(raw as Reply));
  },
  check(w) {
    const snap = w.snapshots.viewed;
    const allowed = pendingValues(w.state);

    expect(w.state.buffer, "every-send-replied-by-quiet").toEqual([]);

    checkPending(snap.pending, allowed);

    expect(snap.shown, "shown-is-pending-else-detail").toEqual(snap.pending ?? snap.observedRemote);
  },
});
