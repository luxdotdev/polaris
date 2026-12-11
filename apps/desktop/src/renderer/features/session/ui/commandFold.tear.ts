/**
 * Interleaving model (ADR 0143) for a command's fold (11-7): the row mounting and unmounting as it
 * scrolls, the command finishing, the pointer entering and leaving, and time passing, in any order.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import { COLLAPSE_DELAY_MS } from "../model/collapse.ts";
import {
  clearFolds,
  elapseFold,
  enterFold,
  foldOf,
  type FoldState,
  hideFold,
  leaveFold,
  showFold,
} from "./commandFold.ts";

const ID = "cmd";

interface App {
  mounted: boolean;
  done: boolean;
  now: number;
}

type Act =
  | { readonly op: "mount" }
  | { readonly op: "unmount" }
  | { readonly op: "finish" }
  | { readonly op: "enter" }
  | { readonly op: "leave" }
  | { readonly op: "tick"; readonly ms: number };

interface Snap {
  readonly state: FoldState;
  readonly hovered: boolean;
}

/** The row's timer, as `useSettled` keeps it: armed only while the row is on screen. */
const fire = (app: App) => {
  const { state, due } = foldOf(ID);

  if (app.mounted && state === "finishing" && due !== null && app.now >= due) elapseFold(ID);
};

const step = (app: App, a: Act) => {
  switch (a.op) {
    case "mount":
      if (app.mounted) return;
      app.mounted = true;
      showFold(ID, app.done, app.now);
      break;
    case "unmount":
      if (!app.mounted) return;
      app.mounted = false;
      hideFold(ID);
      break;
    case "finish":
      app.done = true;

      if (app.mounted) showFold(ID, true, app.now);
      break;
    case "enter":
      if (app.mounted) enterFold(ID);
      break;
    case "leave":
      if (app.mounted) leaveFold(ID);
      break;
    case "tick":
      app.now += a.ms;
      break;
  }
};

const rows = host<App, Act, null, Snap>({
  open() {
    clearFolds();

    return { mounted: false, done: false, now: 0 };
  },
  act(app, a) {
    step(app, a);
    fire(app);

    return null;
  },
  observe: () => {
    const { state, hovered } = foldOf(ID);

    return { state, hovered };
  },
  close() {
    clearFolds();
  },
});

interface State {
  phase: FoldState;
  mounted: boolean;
  done: boolean;
  /** The pointer is over the row now. */
  pointer: boolean;
  now: number;
  due: number | null;
}

const seen = (s: State) => {
  if (s.phase === "unseen") s.phase = s.done ? "settled" : "running";
  else if (s.phase === "running" && s.done) {
    s.phase = "finishing";
    s.due = s.now + COLLAPSE_DELAY_MS;
  }
};

const modelStep = (s: State, a: Act) => {
  switch (a.op) {
    case "mount":
      if (s.mounted) return;
      s.mounted = true;
      seen(s);
      break;
    case "unmount":
    case "leave":
      if (!s.mounted) return;
      s.mounted = a.op === "leave";
      s.pointer = false;

      if (s.phase === "held") s.phase = "settled";
      break;
    case "finish":
      s.done = true;

      if (s.mounted) seen(s);
      break;
    case "enter":
      if (s.mounted) s.pointer = true;
      break;
    case "tick":
      s.now += a.ms;
      break;
  }
};

export default test<Act, State, { rows: typeof rows }>({
  id: "session-command-fold",
  maxSteps: 16,
  hosts: { rows },
  state: () => ({
    phase: "unseen",
    mounted: false,
    done: false,
    pointer: false,
    now: 0,
    due: null,
  }),
  choices(): Choice<Act>[] {
    return [
      choice<Act>({ op: "mount" }, 3),
      choice<Act>({ op: "unmount" }, 2),
      choice<Act>({ op: "finish" }, 2),
      choice<Act>({ op: "enter" }, 2),
      choice<Act>({ op: "leave" }, 2),
      choice<Act>({ op: "tick", ms: COLLAPSE_DELAY_MS / 2 }, 2),
      choice<Act>({ op: "tick", ms: COLLAPSE_DELAY_MS }),
    ];
  },
  act(w, a) {
    const s = w.state;

    modelStep(s, a);

    if (s.mounted && s.phase === "finishing" && s.due !== null && s.now >= s.due)
      s.phase = s.pointer ? "held" : "settled";

    w.hosts.rows.send(a);
  },
  check(w) {
    const snap = w.snapshots.rows;
    const s = w.state;

    expect(snap.state, "the-fold-reads-what-the-row-lived-through").toEqual(s.phase);
    expect(snap.state === "held" && !s.mounted, "never-held-open-by-a-row-off-screen").toEqual(
      false
    );
    expect(snap.hovered && !s.mounted, "a-row-off-screen-is-never-hovered").toEqual(false);
  },
});
