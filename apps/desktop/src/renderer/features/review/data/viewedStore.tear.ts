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
import { markPull, pendingKey, settlePull, viewedStore } from "./viewedStore.ts";

const PULL_ID = "PR_7";

const PATH = "src/serve.ts";

const KEY = pendingKey(PULL_ID, PATH);

const REF = {
  pull: { repo: { owner: "acme", name: "atlas" }, number: 7 },
  pullId: PULL_ID,
  path: PATH,
} as const;

interface PendingCall {
  readonly id: number;
  readonly viewed: boolean;
  readonly resolve: (result: Result<null>) => void;
  readonly done: Promise<boolean>;
}

interface ViewedApp {
  remote: boolean;
  observedRemote: boolean;
  nextId: number;
  inFlight: PendingCall[];
  pendingResolve: ((result: Result<null>) => void) | null;
}

type Act =
  | { op: "click"; viewed: boolean }
  | { op: "answer"; index: number; ok: boolean }
  | { op: "settle" };

type Reply =
  | { kind: "clicked"; id: number; viewed: boolean }
  | { kind: "answered"; id: number; ok: boolean }
  | { kind: "settled"; remote: boolean }
  | { kind: "stale" };

interface Snap {
  pending: boolean | null;
  /** What the Review shows, through the same `pullFileViewed` the file list uses. */
  shown: boolean;
  observedRemote: boolean;
  inFlightIds: number[];
}

const viewed = host<ViewedApp, Act, Reply, Snap>({
  open() {
    viewedStore.setState({ book: emptyBook, pending: new Map() });

    const app: ViewedApp = {
      remote: false,
      observedRemote: false,
      nextId: 0,
      inFlight: [],
      pendingResolve: null,
    };

    const bridge = installFakeBridge();

    bridge.answer(
      "github.files.setViewed",
      () =>
        new Promise<Result<null>>((resolve) => {
          app.pendingResolve = resolve;
        })
    );

    return app;
  },
  async act(app, a) {
    if (a.op === "click") {
      app.pendingResolve = null;
      const id = ++app.nextId;
      const done = markPull(REF, a.viewed);
      const resolve = app.pendingResolve;

      if (resolve !== null) app.inFlight.push({ id, viewed: a.viewed, resolve, done });

      return { kind: "clicked", id, viewed: a.viewed };
    }

    if (a.op === "settle") {
      app.observedRemote = app.remote;
      settlePull(PULL_ID, () => app.observedRemote);

      return { kind: "settled", remote: app.observedRemote };
    }

    const call = app.inFlight[a.index];

    if (call === undefined) return { kind: "stale" };
    app.inFlight.splice(a.index, 1);

    if (a.ok) {
      app.remote = call.viewed;
      call.resolve({ ok: true, value: null });
    } else {
      call.resolve({ ok: false, error: { code: "GitHubError", message: "refused" } });
    }

    await call.done;

    return { kind: "answered", id: call.id, ok: a.ok };
  },
  observe(app) {
    const pending = viewedStore.getState().pending.get(KEY) ?? null;

    return {
      pending,
      shown:
        pullFileViewed(app.observedRemote ? "viewed" : "unviewed", pending ?? undefined) ===
        "viewed",
      observedRemote: app.observedRemote,
      inFlightIds: app.inFlight.map((call) => call.id),
    };
  },
  async close(app) {
    for (const call of app.inFlight.splice(0)) {
      call.resolve({ ok: true, value: null });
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
      return { kind: "markDone", id: r.id, ok: r.ok };
    case "settled":
      return { kind: "detail", rev: 0, viewed: r.remote };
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
    ];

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
