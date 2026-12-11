/**
 * Accept runs under interleavings (01-1): two submits (⌘↵ and a click) in one round, step replies
 * in any order across two Turns, and the popover unmounting between a send and its reply.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import { AcceptBranch, type SessionId, type TurnId } from "@polaris/protocol";
import type { AcceptPorts, AcceptRequest, AcceptStep, Answer } from "../model/flow.ts";
import { acceptRunOf, clearAcceptRuns, subscribeAcceptRuns, submitAccept } from "./runs.ts";

const KEYS = ["h1/s1/t1", "h1/s1/t2"] as const;

type Key = (typeof KEYS)[number];

const STEPS: ReadonlyArray<AcceptStep> = ["accept", "commit", "push"];

interface Call {
  readonly seq: number;
  readonly key: Key;
  readonly step: AcceptStep;
  readonly resolve: (ok: boolean) => void;
}

interface App {
  readonly calls: Call[];
  /** Calls made so far, live or answered. */
  made: number;
  /** What each mounted popover shows, by key. */
  readonly views: Map<Key, { shown: string; readonly stop: () => void }>;
}

type Act =
  | { readonly op: "submit"; readonly key: Key }
  | { readonly op: "answer"; readonly index: number; readonly ok: boolean }
  | { readonly op: "mount"; readonly key: Key }
  | { readonly op: "unmount"; readonly key: Key };

type Reply =
  | { readonly kind: "submitted"; readonly key: Key; readonly started: AcceptStep | null }
  | {
      readonly kind: "answered";
      readonly key: Key;
      readonly step: AcceptStep;
      readonly ok: boolean;
      /** The step the run sent next, if any. */
      readonly next: AcceptStep | null;
    }
  | { readonly kind: "other" };

interface Snap {
  readonly states: Readonly<Record<Key, string>>;
  readonly inFlight: ReadonlyArray<{ readonly key: Key; readonly step: AcceptStep }>;
  readonly views: ReadonlyArray<{ readonly key: Key; readonly shown: string }>;
}

const requestFor = (key: Key): AcceptRequest => ({
  // SAFETY: session ids are branded strings; the key names each Turn's run here.
  sessionId: key as SessionId,
  // SAFETY: as above, for the Turn.
  throughTurnId: key as TurnId,
  revertLaterTurns: false,
  branch: AcceptBranch.cases.Current.make({}),
  granularity: "single",
  title: "Serve on one port",
  body: "",
  turnTitles: [],
  push: true,
  pull: null,
});

const portsFor = (app: App, key: Key): AcceptPorts => {
  const held = <A>(step: AcceptStep, value: A) =>
    new Promise<Answer<A>>((resolve) => {
      app.calls.push({
        seq: ++app.made,
        key,
        step,
        resolve: (ok) =>
          resolve(
            ok
              ? { ok, value }
              : { ok, error: { code: "CommandRejected", message: `${step} refused` } }
          ),
      });
    });

  return {
    accept: () => held("accept", null),
    commit: () => held("commit", { branch: "main", commits: ["c1"], base: null }),
    push: () => held("push", null),
    openPull: () => held("pull", { number: 1, url: "https://example.test/1" }),
    link: () => held("link", null),
  };
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The step `key`'s run sent after call `since`, if any. */
const sentAfter = (app: App, key: Key, since: number) =>
  app.calls.find((c) => c.key === key && c.seq > since)?.step ?? null;

const runsHost = host<App, Act, Reply, Snap>({
  open: () => {
    clearAcceptRuns();

    return { calls: [], made: 0, views: new Map() };
  },
  async act(app, a) {
    switch (a.op) {
      case "submit": {
        const before = app.made;
        const sent = { request: requestFor(a.key), end: "push" as const, account: "" };

        void submitAccept(a.key, sent, portsFor(app, a.key));

        return { kind: "submitted", key: a.key, started: sentAfter(app, a.key, before) };
      }

      case "answer": {
        const [call] = app.calls.splice(a.index, 1);

        if (call === undefined) return { kind: "other" };
        const before = app.made;

        call.resolve(a.ok);
        await settle();

        return {
          kind: "answered",
          key: call.key,
          step: call.step,
          ok: a.ok,
          next: sentAfter(app, call.key, before),
        };
      }

      case "mount": {
        if (app.views.has(a.key)) break;
        // A popover reads the run as `useAcceptRun` does: the store's snapshot on every change.
        const view = { shown: String(acceptRunOf(a.key).value), stop: () => undefined };

        app.views.set(a.key, {
          ...view,
          stop: subscribeAcceptRuns(() => {
            const shown = app.views.get(a.key);

            if (shown !== undefined) shown.shown = String(acceptRunOf(a.key).value);
          }),
        });
        break;
      }

      case "unmount":
        app.views.get(a.key)?.stop();
        app.views.delete(a.key);
        break;
    }

    return { kind: "other" };
  },
  observe: (app) => ({
    states: {
      "h1/s1/t1": String(acceptRunOf("h1/s1/t1").value),
      "h1/s1/t2": String(acceptRunOf("h1/s1/t2").value),
    },
    inFlight: app.calls.map((c) => ({ key: c.key, step: c.step })),
    views: [...app.views].map(([key, v]) => ({ key, shown: v.shown })),
  }),
  async close(app) {
    for (const view of app.views.values()) view.stop();

    for (const call of app.calls.splice(0)) call.resolve(false);
    await settle();
    clearAcceptRuns();
  },
});

interface Expected {
  state: "idle" | "running" | "failed" | "done";
  done: AcceptStep[];
  /** Times AcceptTurns answered ok: never more than once. */
  accepted: number;
}

interface State {
  records: Record<Key, Expected>;
  roundStep: number;
  /** Submits this round per key, whether the key was free when it began, and how many ran. */
  round: Partial<Record<Key, { free: boolean; submits: number; ran: number }>>;
}

const idle = (): Expected => ({ state: "idle", done: [], accepted: 0 });

const nextStep = (record: Expected) => STEPS.find((s) => !record.done.includes(s)) ?? null;

const roundOf = (state: State, key: Key) =>
  (state.round[key] ??= {
    free: state.records[key].state === "idle" || state.records[key].state === "failed",
    submits: 0,
    ran: 0,
  });

const applySubmitted = (state: State, r: Extract<Reply, { kind: "submitted" }>) => {
  if (r.started === null) return;
  const record = state.records[r.key];

  roundOf(state, r.key).ran++;
  expect(
    record.state === "idle" || record.state === "failed",
    `a-busy-or-done-run-sends-nothing:${r.key}`
  ).toEqual(true);
  expect<AcceptStep | null>(r.started, `a-run-resumes-at-the-step-not-done:${r.key}`).toEqual(
    nextStep(record)
  );
  record.state = "running";
};

const applyAnswered = (state: State, r: Extract<Reply, { kind: "answered" }>) => {
  const record = state.records[r.key];

  if (!r.ok) {
    record.state = "failed";
    expect(r.next, `a-failed-step-stops-the-run:${r.key}`).toEqual(null);

    return;
  }

  record.done.push(r.step);

  if (r.step === "accept") record.accepted++;
  const next = nextStep(record);

  expect(r.next, `the-run-sends-the-next-step:${r.key}`).toEqual(next);

  if (next === null) record.state = "done";
};

export default test<Act, State, { runs: typeof runsHost }>({
  id: "accept-runs",
  maxSteps: 16,
  concurrency: 2,
  hosts: { runs: runsHost },
  state: () => ({ records: { "h1/s1/t1": idle(), "h1/s1/t2": idle() }, roundStep: 0, round: {} }),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = KEYS.flatMap((key) => [
      choice<Act>({ op: "submit", key }, 4),
      choice<Act>({ op: "mount", key }),
      choice<Act>({ op: "unmount", key }),
    ]);

    w.snapshots.runs.inFlight.forEach((_, index) => {
      out.push(choice<Act>({ op: "answer", index, ok: true }, 4));
      out.push(choice<Act>({ op: "answer", index, ok: false }));
    });

    return out;
  },
  act(w, a) {
    if (w.state.roundStep !== w.step) {
      w.state.roundStep = w.step;
      w.state.round = {};
    }

    if (a.op === "submit") roundOf(w.state, a.key).submits++;
    w.hosts.runs.send(a);
  },
  reply(w, _sent, raw) {
    // SAFETY: runsHost.act only returns Reply values.
    const r = raw as Reply;

    if (r.kind === "submitted") applySubmitted(w.state, r);
    else if (r.kind === "answered") applyAnswered(w.state, r);
  },
  check(w) {
    const snap = w.snapshots.runs;

    for (const key of KEYS) {
      const record = w.state.records[key];
      const round = w.state.roundStep === w.step ? w.state.round[key] : undefined;

      if (round !== undefined && round.free && round.submits > 0)
        expect(round.ran, `a-submit-on-a-free-run-sends-once:${key}`).toEqual(1);

      expect(snap.states[key], `the-store-follows-the-run:${key}`).toEqual(record.state);
      expect(record.accepted <= 1, `turns-are-accepted-once:${key}`).toEqual(true);
      expect(
        snap.inFlight.filter((c) => c.key === key).length <= 1,
        `one-step-in-flight-per-run:${key}`
      ).toEqual(true);
    }

    for (const view of snap.views)
      expect(view.shown, "a-remounted-popover-shows-the-run").toEqual(snap.states[view.key]);
  },
});
