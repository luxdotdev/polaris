import "../../../test/dom.testing.ts";
import { act as reactAct, cleanup, render } from "@testing-library/react";
import { createElement, useEffect } from "react";
import { choice, expect, host, knownBug, test, type Choice } from "@anomaly/tear/mbt";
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

interface PullDetailApp {
  readonly pullNumber: number;
  readonly pullId: string;
  readonly pull: {
    readonly repo: { readonly owner: string; readonly name: string };
    readonly number: number;
  };
  readonly bridge: FakeBridge;
  rev: number;
  remoteViewed: boolean;
  mounted: boolean;
  loadedRev: number | null;
  loadedViewed: boolean | null;
  nextReqId: number;
  inFlight: PendingDetailReq[];
  pendingViewedResolves: Array<{
    readonly resolve: (result: Result<null>) => void;
    readonly done: Promise<boolean>;
  }>;
  unmountMountView: (() => void) | null;
}

type Act =
  | { op: "mount" }
  | { op: "refresh" }
  | { op: "advanceRemote" }
  | { op: "answer"; index: number; ok: boolean }
  | { op: "poll"; stale: boolean }
  | { op: "clickViewed"; viewed: boolean };

type Reply =
  | { kind: "mounted"; rev: number }
  | { kind: "requested"; rev: number }
  | { kind: "advanced"; rev: number; remoteViewed: boolean }
  | { kind: "answered"; id: number; rev: number; viewed: boolean; ok: boolean }
  | { kind: "polled"; rev: number; viewed: boolean }
  | { kind: "clicked"; viewed: boolean }
  | { kind: "stale" };

interface Snap {
  storedRev: number | null;
  storedViewed: boolean | null;
  remoteRev: number;
  remoteViewed: boolean;
  pendingViewed: boolean | null;
  inFlightRevs: number[];
  mounted: boolean;
}

const makeDetail = (app: PullDetailApp, rev: number, viewed: boolean): PullDetailView =>
  pullDetail({
    id: app.pullId,
    number: app.pullNumber,
    commits: rev,
    headRefOid: `oid-${rev}`,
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

const deliverPoll = (app: PullDetailApp, stale: boolean): Reply => {
  const feed = app.bridge.feeds("github.details")[0];

  if (feed === undefined) return { kind: "stale" };
  const useStale = stale && app.rev > 1;
  const rev = useStale ? app.rev - 1 : app.rev;
  const viewed = useStale ? !app.remoteViewed : app.remoteViewed;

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
      rev: 1,
      remoteViewed: false,
      mounted: false,
      loadedRev: null,
      loadedViewed: null,
      nextReqId: 0,
      inFlight: [],
      pendingViewedResolves: [],
      unmountMountView: null,
    };

    bridge.answer(
      "github.pull.detail",
      (input) =>
        new Promise<Result<PullDetailView>>((resolve) => {
          app.inFlight.push({
            id: ++app.nextReqId,
            refresh: input.refresh ?? true,
            rev: app.rev,
            viewed: app.remoteViewed,
            resolve,
          });
        })
    );
    bridge.answer(
      "github.files.setViewed",
      () =>
        new Promise<Result<null>>((resolve) => {
          app.pendingViewedResolves.push({ resolve, done: Promise.resolve(true) });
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
        app.rev += 1;
        app.remoteViewed = !app.remoteViewed;

        return { kind: "advanced", rev: app.rev, remoteViewed: app.remoteViewed };
      case "clickViewed":
        void markPull({ pull: app.pull, pullId: app.pullId, path: PATH }, a.viewed);

        return { kind: "clicked", viewed: a.viewed };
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
      mounted: app.mounted,
    };
  },
  async close(app) {
    for (const req of app.inFlight.splice(0)) {
      req.resolve({ ok: false, error: { code: "GitHubError", message: "closed" } });
    }

    for (const v of app.pendingViewedResolves.splice(0)) {
      v.resolve({ ok: true, value: null });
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

interface State {
  maxStoredRev: number;
  unansweredPendingViewed: boolean | null;
  lastDeliveredStale: boolean;
  staleDeliveredSinceClick: boolean;
}

export default test<Act, State, { pull: typeof pullHost }>({
  id: "review-pull-detail",
  maxSteps: 12,
  concurrency: 2,
  hosts: { pull: pullHost },
  state: () => ({
    maxStoredRev: 0,
    unansweredPendingViewed: null,
    lastDeliveredStale: false,
    staleDeliveredSinceClick: false,
  }),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.pull;

    const out: Choice<Act>[] = [
      choice<Act>({ op: "refresh" }, 2),
      choice<Act>({ op: "advanceRemote" }, 2),
      choice<Act>({ op: "poll", stale: false }),
      choice<Act>({ op: "poll", stale: true }),
      choice<Act>({ op: "clickViewed", viewed: true }),
      choice<Act>({ op: "clickViewed", viewed: false }),
    ];

    if (!snap.mounted) out.push(choice<Act>({ op: "mount" }));

    for (let index = 0; index < snap.inFlightRevs.length; index++) {
      out.push(choice<Act>({ op: "answer", index, ok: true }, 2));
      out.push(choice<Act>({ op: "answer", index, ok: false }));
    }

    return out;
  },
  act(w, a) {
    w.hosts.pull.send(a);
  },
  reply(w, _sent, raw) {
    // SAFETY: the host's Reply union matches every return value of pullHost.act.
    const r = raw as Reply;

    if (r.kind === "clicked") {
      w.state.unansweredPendingViewed = r.viewed;
      w.state.staleDeliveredSinceClick = false;

      return;
    }

    const delivered =
      r.kind === "answered" && r.ok
        ? { rev: r.rev, viewed: r.viewed }
        : r.kind === "polled"
          ? { rev: r.rev, viewed: r.viewed }
          : null;

    if (delivered === null) return;

    if (delivered.rev >= w.state.maxStoredRev) {
      w.state.maxStoredRev = delivered.rev;
      w.state.lastDeliveredStale = false;

      if (w.state.unansweredPendingViewed === delivered.viewed) {
        w.state.unansweredPendingViewed = null;
        w.state.staleDeliveredSinceClick = false;
      }
    } else {
      w.state.lastDeliveredStale = true;

      if (w.state.unansweredPendingViewed !== null) w.state.staleDeliveredSinceClick = true;
    }
  },
  check(w) {
    const snap = w.snapshots.pull;

    if (
      w.state.staleDeliveredSinceClick &&
      w.state.unansweredPendingViewed !== null &&
      snap.pendingViewed !== w.state.unansweredPendingViewed
    ) {
      knownBug("pull-detail-stale-settles-pending", { issue: "ENG-1441" });
    }

    if (
      w.state.lastDeliveredStale &&
      w.state.maxStoredRev > 0 &&
      snap.storedRev !== null &&
      snap.storedRev < w.state.maxStoredRev
    ) {
      knownBug("pull-detail-stale-overwrites-newer", { issue: "ENG-1441" });
    }

    if (w.state.maxStoredRev > 0) {
      expect(snap.storedRev, "stored-detail-keeps-latest").toEqual(w.state.maxStoredRev);
    }

    if (w.state.unansweredPendingViewed !== null) {
      expect(snap.pendingViewed, "stale-detail-does-not-settle-pending").toEqual(
        w.state.unansweredPendingViewed
      );
    }
  },
});
