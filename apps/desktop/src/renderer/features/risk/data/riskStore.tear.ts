/**
 * The Risk Summary store under interleavings (09-7): the open Review's request changes (a new
 * head, another finished Turn) while runs are in flight, answers land in any order, the Review
 * closes and reopens onto the same cached summary, a refresh runs over a followed summary, and
 * feeds deliver items or end after they were closed.
 */
import "../../../test/dom.testing.ts";
import { choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import type { RequestOutput, Result } from "../../../../shared/api.ts";
import { Subjects } from "../../../commands.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import type { Summary } from "../model/summary.ts";
import { pullSummary } from "../preview/fixtures.ts";
import {
  followRiskSummary,
  type RiskRequest,
  riskOf,
  riskStore,
  runRiskSummary,
} from "./riskStore.ts";

const SUBJECT = "pull:acme/atlas#9";

type RunAnswer = Result<RequestOutput<"review.runRiskSummary">>;

interface Pending {
  /** Which start this answers, in the order runs started. */
  readonly seq: number;
  readonly resolve: (result: RunAnswer) => void;
}

interface App {
  readonly bridge: FakeBridge;
  readonly pending: Pending[];
  /** The open Review's effect cleanup, as React holds it; null once the Review closed. */
  stop: (() => void) | null;
  /** The open Review's request run, for a refresh; null once it closed. */
  run: number | null;
  runs: number;
  seqs: number;
  pushes: number;
  /** Feeds the test ended, by index. */
  readonly ended: Set<number>;
  /** Where each summary the store may show came from: `run:<seq>` or `feed:<index>`. */
  readonly origins: WeakMap<Summary, string>;
}

type Act =
  | { readonly op: "request" }
  | { readonly op: "close" }
  | { readonly op: "refresh" }
  | {
      readonly op: "answer";
      readonly index: number;
      readonly ok: boolean;
      readonly shared: boolean;
    }
  | { readonly op: "push"; readonly feed: number }
  | { readonly op: "end"; readonly feed: number };

type StoreKind = ReturnType<typeof riskOf>["kind"];

interface Shown {
  readonly kind: StoreKind;
  readonly origin: string | null;
}

type Reply =
  | {
      readonly kind: "started";
      readonly run: number;
      readonly seq: number;
      readonly refresh: boolean;
      readonly before: Shown;
      readonly after: Shown;
    }
  | { readonly kind: "closed" }
  | {
      readonly kind: "answered";
      readonly seq: number | null;
      readonly ok: boolean;
      readonly before: Shown;
      readonly after: Shown;
    }
  | {
      readonly kind: "pushed";
      readonly feed: number;
      /** The code closed this feed before the push. */
      readonly closed: boolean;
      /** Neither closed nor ended, with the Review open. */
      readonly live: boolean;
      readonly shown: boolean;
    }
  | { readonly kind: "ended" };

interface Feed {
  readonly closed: boolean;
  readonly ended: boolean;
}

interface Snap {
  readonly pending: number;
  readonly feeds: ReadonlyArray<Feed>;
}

// SAFETY: summary ids are branded strings the Host chose; a shared id is a cached summary.
const summaryIdOf = (seq: number, shared: boolean) =>
  (shared ? "rs-shared" : `rs-${seq}`) as Summary["id"];

/** Every run asks for the same subject; the Host answers whatever the model picks. */
const requestFor = (run: number): RiskRequest => ({
  hostKey: "h1",
  // SAFETY: Workspace ids are branded strings; any one names the Workspace here.
  workspaceId: "w1" as RiskRequest["workspaceId"],
  subject: Subjects.PullRequest({
    pullRequest: { repo: { host: "github.com", owner: "acme", name: "atlas" }, number: 9 },
    baseRef: "main",
  }),
  checkoutId: null,
  since: `r${run}`,
  context: null,
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const shownOf = (app: App): Shown => {
  const state = riskOf(SUBJECT);

  return {
    kind: state.kind,
    origin: state.kind === "ready" ? (app.origins.get(state.summary) ?? null) : null,
  };
};

const feedsOf = (app: App) => app.bridge.feeds("review.watchRiskSummary");

const start = (app: App, run: number, refresh: boolean, how: () => void): Reply => {
  const before = shownOf(app);
  const seq = ++app.seqs;

  how();

  return { kind: "started", run, seq, refresh, before, after: shownOf(app) };
};

const answer = async (app: App, a: Extract<Act, { op: "answer" }>): Promise<Reply> => {
  const before = shownOf(app);
  const [call] = app.pending.splice(a.index, 1);

  if (call === undefined) return { kind: "answered", seq: null, ok: a.ok, before, after: before };

  if (a.ok) {
    const summary = { ...pullSummary([]), id: summaryIdOf(call.seq, a.shared) };

    app.origins.set(summary, `run:${call.seq}`);
    call.resolve({ ok: true, value: summary });
  } else {
    call.resolve({ ok: false, error: { code: "CommandRejected", message: `refused ${call.seq}` } });
  }

  await settle();

  return { kind: "answered", seq: call.seq, ok: a.ok, before, after: shownOf(app) };
};

const push = (app: App, index: number): Reply => {
  const feed = feedsOf(app)[index];

  if (feed === undefined) return { kind: "ended" };
  const summary = { ...pullSummary([]), id: feed.input.summaryId };
  const origin = `feed:${index}:${++app.pushes}`;

  app.origins.set(summary, origin);
  const closed = feed.closed();
  const live = !closed && !app.ended.has(index) && app.run !== null;

  feed.listener.items([summary]);

  return { kind: "pushed", feed: index, closed, live, shown: shownOf(app).origin === origin };
};

const riskHost = host<App, Act, Reply, Snap>({
  open() {
    riskStore.setState({}, true);
    const bridge = installFakeBridge();

    const app: App = {
      bridge,
      pending: [],
      stop: null,
      run: null,
      runs: 0,
      seqs: 0,
      pushes: 0,
      ended: new Set(),
      origins: new WeakMap(),
    };

    bridge.answer(
      "review.runRiskSummary",
      () =>
        new Promise<RunAnswer>((resolve) => {
          app.pending.push({ seq: app.seqs, resolve });
        })
    );

    return app;
  },
  async act(app, a) {
    switch (a.op) {
      case "request": {
        const run = ++app.runs;

        return start(app, run, false, () => {
          // The request key changed: React runs the old effect's cleanup, then the new effect.
          app.stop?.();
          app.run = run;
          app.stop = followRiskSummary(SUBJECT, requestFor(run));
        });
      }

      case "refresh": {
        const run = app.run ?? 0;

        return start(app, run, true, () => void runRiskSummary(SUBJECT, requestFor(run), true));
      }

      case "close":
        app.stop?.();
        app.stop = null;
        app.run = null;

        return { kind: "closed" };
      case "answer":
        return answer(app, a);
      case "push":
        return push(app, a.feed);
      case "end":
        app.ended.add(a.feed);
        feedsOf(app)[a.feed]?.listener.end?.(null);

        return { kind: "ended" };
    }
  },
  observe: (app) => ({
    pending: app.pending.length,
    feeds: feedsOf(app).map((feed, index) => ({
      closed: feed.closed(),
      ended: app.ended.has(index),
    })),
  }),
  async close(app) {
    app.stop?.();

    for (const call of app.pending.splice(0)) {
      call.resolve({ ok: false, error: { code: "CommandRejected", message: "closed" } });
    }

    await settle();
    standInBridge(null);
    riskStore.setState({}, true);
  },
});

interface State {
  /** The open Review's request run, or null once it closed. */
  latest: number | null;
  /** The start whose answer counts; null once the Review closed. */
  live: number | null;
  /** The runs of the answers the store showed, in order. */
  shownRuns: number[];
  runOfSeq: Record<number, number>;
  /** The last act was a refresh. */
  refreshed: boolean;
}

const open = (feed: Feed) => !feed.closed && !feed.ended;

const checkStarted = (w: { state: State }, r: Extract<Reply, { kind: "started" }>) => {
  w.state.live = r.seq;
  w.state.runOfSeq[r.seq] = r.run;

  if (!r.refresh) w.state.latest = r.run;
  expect(r.after.kind, "a-run-shows-starting-unless-a-summary-is-shown").toEqual(
    r.before.kind === "ready" ? "ready" : "starting"
  );
};

const checkAnswered = (w: { state: State }, r: Extract<Reply, { kind: "answered" }>) => {
  if (r.seq === null) return;

  if (r.seq !== w.state.live) {
    expect(r.after, "a-stale-answer-changes-nothing").toEqual(r.before);

    return;
  }

  if (r.ok) {
    expect(r.after.origin, "the-latest-answer-is-shown").toEqual(`run:${r.seq}`);
    w.state.shownRuns.push(w.state.runOfSeq[r.seq] ?? 0);

    return;
  }

  // A refusal keeps a shown summary, and shows the failure only when nothing was shown.
  if (r.before.kind === "ready")
    expect(r.after, "a-refusal-keeps-a-shown-summary").toEqual(r.before);
  else expect(r.after.kind, "a-refusal-with-nothing-shown-fails").toEqual("failed");
};

const checkPushed = (r: Extract<Reply, { kind: "pushed" }>) => {
  if (r.closed) expect(r.shown, "a-closed-feed-never-reaches-the-store").toEqual(false);

  if (r.live) expect(r.shown, "the-live-feed-reaches-the-store").toEqual(true);
};

export default test<Act, State, { risk: typeof riskHost }>({
  id: "risk-summary-latest-wins",
  maxSteps: 14,
  hosts: { risk: riskHost },
  state: () => ({ latest: null, live: null, shownRuns: [], runOfSeq: {}, refreshed: false }),
  choices(w): Choice<Act>[] {
    const { pending, feeds } = w.snapshots.risk;
    const out: Choice<Act>[] = [choice<Act>({ op: "request" }, 3), choice<Act>({ op: "close" })];

    if (w.state.latest !== null) out.push(choice<Act>({ op: "refresh" }, 2));

    for (let index = 0; index < pending; index++) {
      out.push(choice<Act>({ op: "answer", index, ok: true, shared: true }, 2));
      out.push(choice<Act>({ op: "answer", index, ok: true, shared: false }, 2));
      out.push(choice<Act>({ op: "answer", index, ok: false, shared: false }));
    }

    feeds.forEach((feed, index) => {
      if (feed.ended) return;
      out.push(choice<Act>({ op: "push", feed: index }, 2));
      out.push(choice<Act>({ op: "end", feed: index }));
    });

    return out;
  },
  act(w, a) {
    w.state.refreshed = a.op === "refresh";

    if (a.op === "close") w.state.latest = null;
    w.hosts.risk.send(a);
  },
  reply(w, _sent, raw) {
    // SAFETY: riskHost.act only returns Reply values.
    const r = raw as Reply;

    if (r.kind === "started") checkStarted(w, r);
    else if (r.kind === "closed") w.state.live = null;
    else if (r.kind === "answered") checkAnswered(w, r);
    else if (r.kind === "pushed") checkPushed(r);
  },
  check(w) {
    const { feeds } = w.snapshots.risk;
    const { shownRuns } = w.state;
    const live = feeds.filter(open);

    for (let i = 1; i < shownRuns.length; i++)
      expect(
        shownRuns[i]! >= shownRuns[i - 1]!,
        "an-older-run-never-overwrites-a-newer-one"
      ).toEqual(true);

    expect(live.length <= 1, "one-feed-per-subject").toEqual(true);

    if (w.state.latest === null) expect(live.length, "a-closed-review-follows-nothing").toEqual(0);

    if (w.state.refreshed) expect(live.length, "a-refresh-closes-the-prior-watch").toEqual(0);
  },
});
