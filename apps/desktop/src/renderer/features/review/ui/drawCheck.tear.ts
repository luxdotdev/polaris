/**
 * The diff's draw check under interleavings (09-6): batches landing inside a check, Pierre's
 * draws at any point, timers firing late or out of order, and the pane hidden or unmounted.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import { draws } from "./drawCheck.ts";

const KEY = "session:local:s1";

interface Timer {
  readonly round: 1 | 2;
  readonly attempt: number;
}

interface App {
  /** Every timer the pane armed, oldest first; fired or cleared ones stay, as a late callback could. */
  readonly timers: Timer[];
  armed: string | null;
  count: number;
  active: boolean;
  /** Since the current check's first round began: a draw was reported, and files sent again. */
  drew: boolean;
  resends: number;
}

type Act =
  | { readonly op: "batch"; readonly count: number }
  | { readonly op: "visible"; readonly active: boolean }
  | { readonly op: "render" }
  | {
      readonly op: "fire";
      readonly index: number;
      readonly drawn: boolean;
      readonly instance: boolean;
    }
  | { readonly op: "retry" }
  | { readonly op: "unmount" };

type Reply =
  | { readonly kind: "fired"; readonly resent: boolean; readonly current: boolean }
  | { readonly kind: "other" };

interface Snap {
  readonly value: string;
  readonly round: number;
  readonly attempt: number;
  readonly timers: number;
  readonly drew: boolean;
  readonly resends: number;
}

const snapshot = () => draws.get(KEY);

/** The pane's timer effect: one timer per check, armed when the check (round, attempt) begins. */
const arm = (app: App) => {
  const s = snapshot();

  if (!s.matches("checking")) return void (app.armed = null);
  const id = `${s.context.round}/${s.context.attempt}`;

  if (app.armed === id) return;
  app.armed = id;

  if (s.context.round === 1) {
    app.drew = false;
    app.resends = 0;
  }

  app.timers.push({ round: s.context.round, attempt: s.context.attempt });
};

const sync = (app: App) => {
  draws.send(KEY, { type: "sync", count: app.count, active: app.active });
  arm(app);
};

const paneHost = host<App, Act, Reply, Snap>({
  open: () => {
    draws.clear();

    return { timers: [], armed: null, count: 0, active: true, drew: false, resends: 0 };
  },
  act(app, a) {
    switch (a.op) {
      case "batch":
        app.count = a.count;
        sync(app);
        break;
      case "visible":
        app.active = a.active;
        sync(app);
        break;
      case "render":
        app.drew = true;
        draws.send(KEY, { type: "rendered" });
        arm(app);
        break;
      case "fire": {
        const timer = app.timers[a.index];

        if (timer === undefined) break;

        const s = snapshot();

        const current =
          s.matches("checking") &&
          s.context.round === timer.round &&
          s.context.attempt === timer.attempt;

        const { emitted } = draws.step(KEY, {
          type: "deadline",
          ...timer,
          drawn: a.drawn,
          instance: a.instance,
        });

        if (emitted.length > 0) app.resends++;
        arm(app);

        return { kind: "fired", resent: emitted.length > 0, current };
      }

      case "retry":
        draws.send(KEY, { type: "retry" });
        arm(app);
        break;
      case "unmount":
        draws.forget(KEY);
        app.armed = null;
        app.count = 0;
        app.active = true;
        break;
    }

    return { kind: "other" };
  },
  observe: (app) => {
    const s = snapshot();

    return {
      value: String(s.value),
      round: s.context.round,
      attempt: s.context.attempt,
      timers: app.timers.length,
      drew: app.drew,
      resends: app.resends,
    };
  },
  close: () => {
    draws.clear();
  },
});

interface State {
  /** The round's step, the check when it began, and its ops. */
  roundStep: number;
  before: string;
  ops: Act[];
}

const at = (s: Snap) => `${s.value}/${s.round}/${s.attempt}`;

export default test<Act, State, { pane: typeof paneHost }>({
  id: "review-draw-check",
  maxSteps: 14,
  concurrency: 2,
  hosts: { pane: paneHost },
  state: () => ({ roundStep: -1, before: "", ops: [] }),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [
      choice<Act>({ op: "batch", count: 0 }),
      choice<Act>({ op: "batch", count: 2 }, 3),
      choice<Act>({ op: "batch", count: 5 }, 3),
      choice<Act>({ op: "visible", active: false }),
      choice<Act>({ op: "visible", active: true }),
      choice<Act>({ op: "render" }, 2),
      choice<Act>({ op: "retry" }),
      choice<Act>({ op: "unmount" }),
    ];

    for (let index = 0; index < w.snapshots.pane.timers; index++)
      for (const drawn of [true, false])
        for (const instance of [true, false])
          out.push(choice<Act>({ op: "fire", index, drawn, instance }, drawn ? 1 : 2));

    return out;
  },
  act(w, a) {
    if (w.state.roundStep !== w.step) {
      w.state.roundStep = w.step;
      w.state.before = at(w.snapshots.pane);
      w.state.ops = [];
    }

    w.state.ops.push(a);
    w.hosts.pane.send(a);
  },
  reply(w, _sent, raw) {
    // SAFETY: paneHost.act only returns Reply values.
    const r = raw as Reply;

    if (r.kind !== "fired") return;

    expect(r.resent && !r.current, "a-stale-timer-sends-nothing").toEqual(false);
  },
  check(w) {
    const s = w.snapshots.pane;
    const { before, ops } = w.state;

    expect(s.resends <= 1, "files-are-sent-again-at-most-once-per-check").toEqual(true);

    if (s.value === "undrawn") expect(s.drew, "no-false-alarm-after-a-draw").toEqual(false);

    const batchesOnly = ops.every((o) => o.op === "batch" && o.count > 0);

    if (batchesOnly && before.startsWith("checking/"))
      expect(at(s), "a-batch-never-restarts-a-check").toEqual(before);
  },
});
