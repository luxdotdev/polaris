/**
 * The Risk Summary store under interleavings (09-7): the open Review's request changes (a new
 * head, another finished Turn) while runs are in flight, answers land in any order, and the
 * Review closes before its run answers.
 */
import "../../../test/dom.testing.ts";
import { choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import type { RequestOutput, Result } from "../../../../shared/api.ts";
import { Subjects } from "../../../commands.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import type { Summary } from "../model/summary.ts";
import { pullSummary } from "../preview/fixtures.ts";
import { followRiskSummary, type RiskRequest, riskOf, riskStore } from "./riskStore.ts";

const SUBJECT = "pull:acme/atlas#9";

type RunAnswer = Result<RequestOutput<"review.runRiskSummary">>;

interface Pending {
  readonly run: number;
  readonly resolve: (result: RunAnswer) => void;
}

interface App {
  readonly bridge: FakeBridge;
  readonly pending: Pending[];
  /** The open Review's effect cleanup, as React holds it; null once the Review closed. */
  stop: (() => void) | null;
  runs: number;
  /** The run of each ready summary the store showed, in order. */
  readonly shown: number[];
  readonly unsubscribe: () => void;
}

type Act =
  | { readonly op: "request" }
  | { readonly op: "close" }
  | { readonly op: "answer"; readonly index: number; readonly ok: boolean };

type Reply =
  | { readonly kind: "requested"; readonly run: number }
  | { readonly kind: "closed" }
  | { readonly kind: "answered"; readonly run: number | null; readonly ok: boolean };

interface Snap {
  readonly pending: number;
  readonly shown: ReadonlyArray<number>;
  /** The run of each feed still open. */
  readonly openFeeds: ReadonlyArray<number>;
}

// SAFETY: summary ids are branded strings the Host chose; `rs-<run>` names run n's summary.
const summaryId = (run: number) => `rs-${run}` as Summary["id"];

const runOf = (summaryId: string) => Number(summaryId.slice("rs-".length));

/** Run n asks for `since: rn`, so its answer can carry the run it belongs to. */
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

const riskHost = host<App, Act, Reply, Snap>({
  open() {
    riskStore.setState({}, true);
    const bridge = installFakeBridge();
    const shown: number[] = [];

    const app: App = {
      bridge,
      pending: [],
      stop: null,
      runs: 0,
      shown,
      unsubscribe: riskStore.subscribe(() => {
        const state = riskOf(SUBJECT);

        if (state.kind === "ready") shown.push(runOf(state.summary.id));
      }),
    };

    bridge.answer(
      "review.runRiskSummary",
      (input) =>
        new Promise<RunAnswer>((resolve) => {
          app.pending.push({ run: Number((input.since ?? "r0").slice(1)), resolve });
        })
    );

    return app;
  },
  async act(app, a) {
    switch (a.op) {
      case "request": {
        // The request key changed: React runs the old effect's cleanup, then the new effect.
        app.stop?.();
        const run = ++app.runs;

        app.stop = followRiskSummary(SUBJECT, requestFor(run));

        return { kind: "requested", run };
      }

      case "close":
        app.stop?.();
        app.stop = null;

        return { kind: "closed" };
      case "answer": {
        const [call] = app.pending.splice(a.index, 1);

        if (call === undefined) return { kind: "answered", run: null, ok: a.ok };
        call.resolve(
          a.ok
            ? { ok: true, value: { ...pullSummary([]), id: summaryId(call.run) } }
            : { ok: false, error: { code: "CommandRejected", message: `refused ${call.run}` } }
        );
        await settle();

        return { kind: "answered", run: call.run, ok: a.ok };
      }
    }
  },
  observe: (app) => ({
    pending: app.pending.length,
    shown: app.shown.slice(),
    openFeeds: app.bridge
      .feeds("review.watchRiskSummary")
      .filter((feed) => !feed.closed())
      .map((feed) => runOf(feed.input.summaryId)),
  }),
  async close(app) {
    app.stop?.();

    for (const call of app.pending.splice(0)) {
      call.resolve({ ok: false, error: { code: "CommandRejected", message: "closed" } });
    }

    await settle();
    app.unsubscribe();
    standInBridge(null);
    riskStore.setState({}, true);
  },
});

interface State {
  /** The open Review's request, or null once it closed. */
  latest: number | null;
  /** The latest request's run answered with a summary while the Review was open. */
  latestAnswered: boolean;
}

export default test<Act, State, { risk: typeof riskHost }>({
  id: "risk-summary-latest-wins",
  maxSteps: 12,
  hosts: { risk: riskHost },
  state: () => ({ latest: null, latestAnswered: false }),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [choice<Act>({ op: "request" }, 3), choice<Act>({ op: "close" })];

    for (let index = 0; index < w.snapshots.risk.pending; index++) {
      out.push(choice<Act>({ op: "answer", index, ok: true }, 3));
      out.push(choice<Act>({ op: "answer", index, ok: false }));
    }

    return out;
  },
  act(w, a) {
    w.hosts.risk.send(a);
  },
  reply(w, _sent, raw) {
    // SAFETY: riskHost.act only returns Reply values.
    const r = raw as Reply;

    if (r.kind === "requested") w.state = { latest: r.run, latestAnswered: false };
    else if (r.kind === "closed") w.state = { latest: null, latestAnswered: false };
    else if (r.ok && r.run !== null && r.run === w.state.latest) w.state.latestAnswered = true;
  },
  check(w) {
    const { shown, openFeeds } = w.snapshots.risk;

    for (let i = 1; i < shown.length; i++)
      expect(shown[i]! >= shown[i - 1]!, "an-older-run-never-overwrites-a-newer-one").toEqual(true);

    if (w.state.latestAnswered)
      expect(shown.at(-1) ?? null, "the-latest-answer-is-shown").toEqual(w.state.latest);

    expect(openFeeds.length <= 1, "one-feed-per-subject").toEqual(true);

    if (w.state.latest === null) expect(openFeeds, "a-closed-review-follows-nothing").toEqual([]);
    else
      for (const run of openFeeds)
        expect(run, "the-feed-follows-the-latest-run").toEqual(w.state.latest);
  },
});
