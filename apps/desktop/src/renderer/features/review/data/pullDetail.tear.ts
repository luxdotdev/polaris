import "../../../test/dom.testing.ts";
import { act as reactAct, cleanup, render } from "@testing-library/react";
import { createElement, useEffect } from "react";
import { choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import type { Result } from "../../../../shared/api.ts";
import type { PullDetailView } from "../../../../shared/github.ts";
import { standInBridge } from "../../bridge.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { pullDetail } from "../../../test/github.testing.ts";
import { emptyBook } from "../model/viewed.ts";
import {
  refreshPullDetail,
  useDetailsFeed,
  useLoadedPullDetail,
  usePullDetail,
} from "./pullDetail.ts";
import {
  checkPending,
  initialRound,
  noteReply,
  noteSent,
  pendingValues,
  type MarkEvent,
  type RoundState,
} from "./viewedModel.testing.ts";
import { markPull, pendingKey, viewedStore } from "./viewedStore.ts";

const PATH = "src/serve.ts";

let nextTrial = 0;

interface PendingDetailReq {
  readonly id: number;
  readonly refresh: boolean;
  readonly rev: number;
  readonly viewed: boolean;
  readonly resolve: (result: Result<PullDetailView>) => void;
}

type Ack = Result<{ readonly revision: number }>;

interface PendingMark {
  readonly id: number;
  readonly viewed: boolean;
  readonly resolve: (result: Ack) => void;
  readonly done: Promise<boolean>;
}

interface PullDetailApp {
  readonly pullNumber: number;
  readonly pullId: string;
  readonly pull: {
    readonly repo: { readonly owner: string; readonly name: string };
    readonly number: number;
  };
  readonly bridge: FakeBridge;
  /** Main's detail revision: the count of fetches started, each stamped when it starts. */
  rev: number;
  remoteViewed: boolean;
  /** What each fetch read from GitHub, by revision, so a stale poll carries what it saw. */
  history: boolean[];
  mounted: boolean;
  loadedRev: number | null;
  loadedViewed: boolean | null;
  nextReqId: number;
  inFlight: PendingDetailReq[];
  nextMarkId: number;
  marks: PendingMark[];
  markResolve: ((result: Ack) => void) | null;
  unmountMountView: (() => void) | null;
}

type Act =
  | { op: "mount" }
  | { op: "refresh" }
  | { op: "advanceRemote" }
  | { op: "answer"; index: number; ok: boolean }
  | { op: "poll"; stale: boolean }
  | { op: "clickViewed"; viewed: boolean }
  | { op: "answerMark"; index: number; ok: boolean };

type Reply =
  | { kind: "mounted"; rev: number }
  | { kind: "requested"; rev: number }
  | { kind: "advanced"; remoteViewed: boolean }
  | { kind: "answered"; id: number; rev: number; viewed: boolean; ok: boolean }
  | { kind: "polled"; rev: number; viewed: boolean }
  | { kind: "clicked"; id: number; viewed: boolean }
  | { kind: "marked"; id: number; ok: boolean; stamp: number }
  | { kind: "stale" };

interface Snap {
  storedRev: number | null;
  storedViewed: boolean | null;
  remoteRev: number;
  remoteViewed: boolean;
  pendingViewed: boolean | null;
  inFlightRevs: number[];
  markIds: number[];
  mounted: boolean;
}

const makeDetail = (app: PullDetailApp, rev: number, viewed: boolean): PullDetailView =>
  pullDetail({
    id: app.pullId,
    number: app.pullNumber,
    commits: rev,
    headRefOid: `oid-${rev}`,
    revision: rev,
    files: [
      {
        path: PATH,
        changeType: "MODIFIED",
        viewed: viewed ? "viewed" : "unviewed",
        additions: 1,
        deletions: 0,
      },
    ],
  });

const Harness = ({
  pull,
  onDetail,
}: {
  readonly pull: PullDetailApp["pull"];
  readonly onDetail: (detail: PullDetailView | null) => void;
}) => {
  useDetailsFeed();
  const detail = useLoadedPullDetail(pull);

  useEffect(() => {
    onDetail(detail);
  }, [detail, onDetail]);

  return null;
};

const MountView = ({ pull }: { readonly pull: PullDetailApp["pull"] }) => {
  usePullDetail(pull);

  return null;
};

const flushReact = async () => {
  await reactAct(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

const mountPullView = (app: PullDetailApp): Reply => {
  if (app.mounted) return { kind: "stale" };
  app.mounted = true;
  const rendered = render(createElement(MountView, { pull: app.pull }));

  app.unmountMountView = rendered.unmount;

  return { kind: "mounted", rev: app.rev };
};

/** Main starts a detail fetch: stamps the next revision and reads GitHub's state now. */
const startFetch = (app: PullDetailApp) => {
  app.rev += 1;
  app.history[app.rev] = app.remoteViewed;

  return app.rev;
};

const deliverPoll = (app: PullDetailApp, stale: boolean): Reply => {
  const feed = app.bridge.feeds("github.details")[0];

  if (feed === undefined || (stale && app.rev < 1)) return { kind: "stale" };
  // A stale poll re-delivers the latest fetch already started, late: it may predate a mark.
  const rev = stale ? app.rev : startFetch(app);
  const viewed = app.history[rev] ?? false;

  feed.listener.items([[makeDetail(app, rev, viewed)]]);

  return { kind: "polled", rev, viewed };
};

const answerDetail = async (app: PullDetailApp, index: number, ok: boolean): Promise<Reply> => {
  const req = app.inFlight[index];

  if (req === undefined) return { kind: "stale" };
  app.inFlight.splice(index, 1);

  if (ok) {
    req.resolve({ ok: true, value: makeDetail(app, req.rev, req.viewed) });
  } else {
    req.resolve({ ok: false, error: { code: "GitHubError", message: "timeout" } });
  }

  await Promise.resolve();
  await Promise.resolve();

  return { kind: "answered", id: req.id, rev: req.rev, viewed: req.viewed, ok };
};

const clickViewed = (app: PullDetailApp, viewed: boolean): Reply => {
  app.markResolve = null;
  const id = ++app.nextMarkId;
  const done = markPull({ pull: app.pull, pullId: app.pullId, path: PATH }, viewed);
  const resolve = app.markResolve;

  if (resolve !== null) app.marks.push({ id, viewed, resolve, done });

  return { kind: "clicked", id, viewed };
};

/** GitHub answers a Viewed click; an accepted one is GitHub's state from the next revision. */
const answerMark = async (app: PullDetailApp, index: number, ok: boolean): Promise<Reply> => {
  const mark = app.marks[index];

  if (mark === undefined) return { kind: "stale" };
  app.marks.splice(index, 1);

  const stamp = app.rev;

  if (ok) {
    app.remoteViewed = mark.viewed;
    mark.resolve({ ok: true, value: { revision: stamp } });
  } else {
    mark.resolve({ ok: false, error: { code: "GitHubError", message: "refused" } });
  }

  await mark.done;

  return { kind: "marked", id: mark.id, ok, stamp };
};

const pullHost = host<PullDetailApp, Act, Reply, Snap>({
  open() {
    cleanup();
    viewedStore.setState({ book: emptyBook, pending: new Map() });
    const pullNumber = ++nextTrial;
    const pullId = `PR_${pullNumber}`;
    const bridge = installFakeBridge();

    const app: PullDetailApp = {
      pullNumber,
      pullId,
      pull: { repo: { owner: "acme", name: "atlas" }, number: pullNumber },
      bridge,
      rev: 0,
      remoteViewed: false,
      history: [],
      mounted: false,
      loadedRev: null,
      loadedViewed: null,
      nextReqId: 0,
      inFlight: [],
      nextMarkId: 0,
      marks: [],
      markResolve: null,
      unmountMountView: null,
    };

    bridge.answer(
      "github.pull.detail",
      (input) =>
        new Promise<Result<PullDetailView>>((resolve) => {
          app.inFlight.push({
            id: ++app.nextReqId,
            refresh: input.refresh ?? true,
            rev: startFetch(app),
            viewed: app.remoteViewed,
            resolve,
          });
        })
    );
    bridge.answer(
      "github.files.setViewed",
      () =>
        new Promise<Ack>((resolve) => {
          app.markResolve = resolve;
        })
    );

    const onDetail = (detail: PullDetailView | null) => {
      app.loadedRev = detail?.commits ?? null;
      app.loadedViewed = detail === null ? null : detail.files[0]?.viewed === "viewed";
    };

    render(createElement(Harness, { pull: app.pull, onDetail }));

    return app;
  },
  act(app, a) {
    switch (a.op) {
      case "mount":
        return mountPullView(app);
      case "refresh":
        void refreshPullDetail(app.pull, true);

        return { kind: "requested", rev: app.rev };
      case "advanceRemote":
        app.remoteViewed = !app.remoteViewed;

        return { kind: "advanced", remoteViewed: app.remoteViewed };
      case "clickViewed":
        return clickViewed(app, a.viewed);
      case "answerMark":
        return answerMark(app, a.index, a.ok);
      case "poll":
        return deliverPoll(app, a.stale);
      case "answer":
        return answerDetail(app, a.index, a.ok);
    }
  },
  async settle() {
    await flushReact();
  },
  observe(app) {
    const key = pendingKey(app.pullId, PATH);

    return {
      storedRev: app.loadedRev,
      storedViewed: app.loadedViewed,
      remoteRev: app.rev,
      remoteViewed: app.remoteViewed,
      pendingViewed: viewedStore.getState().pending.get(key) ?? null,
      inFlightRevs: app.inFlight.map((req) => req.rev),
      markIds: app.marks.map((mark) => mark.id),
      mounted: app.mounted,
    };
  },
  async close(app) {
    for (const req of app.inFlight.splice(0)) {
      req.resolve({ ok: false, error: { code: "GitHubError", message: "closed" } });
    }

    for (const mark of app.marks.splice(0)) {
      mark.resolve({ ok: true, value: { revision: app.rev } });
      await mark.done;
    }

    await flushReact();
    reactAct(() => {
      app.unmountMountView?.();
      cleanup();
    });
    standInBridge(null);
    viewedStore.setState({ book: emptyBook, pending: new Map() });
  },
});

const eventOf = (r: Reply): MarkEvent => {
  switch (r.kind) {
    case "clicked":
      return { kind: "click", id: r.id, viewed: r.viewed };
    case "marked":
      return { kind: "markDone", id: r.id, ok: r.ok, stamp: r.stamp };
    case "answered":
      return r.ok
        ? { kind: "detail", rev: r.rev, viewed: r.viewed, ordered: true }
        : { kind: "none" };
    case "polled":
      return { kind: "detail", rev: r.rev, viewed: r.viewed, ordered: true };
    case "mounted":
    case "requested":
    case "advanced":
    case "stale":
      return { kind: "none" };
  }
};

export default test<Act, RoundState, { pull: typeof pullHost }>({
  id: "review-pull-detail",
  maxSteps: 14,
  concurrency: 2,
  hosts: { pull: pullHost },
  state: initialRound,
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.pull;

    const out: Choice<Act>[] = [
      choice<Act>({ op: "refresh" }, 2),
      choice<Act>({ op: "advanceRemote" }),
      choice<Act>({ op: "poll", stale: false }, 2),
      choice<Act>({ op: "poll", stale: true }, 2),
      choice<Act>({ op: "clickViewed", viewed: true }),
      choice<Act>({ op: "clickViewed", viewed: false }),
    ];

    if (!snap.mounted) out.push(choice<Act>({ op: "mount" }));

    for (let index = 0; index < snap.inFlightRevs.length; index++) {
      out.push(choice<Act>({ op: "answer", index, ok: true }, 2));
      out.push(choice<Act>({ op: "answer", index, ok: false }));
    }

    for (let index = 0; index < snap.markIds.length; index++) {
      out.push(choice<Act>({ op: "answerMark", index, ok: true }, 2));
      out.push(choice<Act>({ op: "answerMark", index, ok: false }, 2));
    }

    return out;
  },
  act(w, a) {
    noteSent(w.state);
    w.hosts.pull.send(a);
  },
  reply(w, _sent, raw) {
    // SAFETY: the host's Reply union matches every return value of pullHost.act.
    noteReply(w.state, eventOf(raw as Reply));
  },
  check(w) {
    const snap = w.snapshots.pull;
    const storedRev = w.state.worlds[0]?.storedRev ?? 0;

    expect(w.state.buffer, "every-send-replied-by-quiet").toEqual([]);

    if (storedRev > 0) expect(snap.storedRev, "stored-detail-keeps-latest").toEqual(storedRev);

    checkPending(snap.pendingViewed, pendingValues(w.state));
  },
});
