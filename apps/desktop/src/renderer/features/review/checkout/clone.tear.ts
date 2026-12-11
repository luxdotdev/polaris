/**
 * "Clone on…" under interleavings (08-8), through the real `clone.ts`: Clone and Retry pressed
 * while a free folder is looked for, a Workspace coming to hold the repository at any step, and
 * git's exit, the Host dropping and the Host's answer to RegisterWorkspace in any order.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import { Data, Predicate } from "effect";
import type { OpenPull, RequestOutput, Result, TerminalItem } from "../../../../shared/api.ts";
import type { FakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { drawers } from "../../terminal/store.ts";
import { clearClones, cloneOn, forgetClone } from "./clone.ts";
import { setUp } from "./harness.testing.tsx";

const Items = Data.taggedEnum<TerminalItem>();

type Act =
  | { readonly op: "clone" }
  | { readonly op: "stat" }
  | { readonly op: "held" }
  | { readonly op: "exit"; readonly code: number }
  | { readonly op: "lost" }
  | { readonly op: "registered"; readonly ok: boolean };

interface App {
  readonly pull: OpenPull;
  readonly bridge: FakeBridge;
  /** `files.stat` requests the Host hasn't answered, in order. */
  readonly stats: Array<() => void>;
  /** RegisterWorkspace requests the Host hasn't answered, in order. */
  readonly registers: Array<(answer: Dispatched) => void>;
}

interface Snap {
  readonly looking: number;
  readonly opened: number;
  readonly registers: number;
}

let trial = 0;

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

type Dispatched = Result<RequestOutput<"dispatch">>;

const SENT: Dispatched = { ok: true, value: { sequence: null } };

const REFUSED: Dispatched = { ok: false, error: { code: "Rejected", message: "no" } };

const MISSING = { ok: false, error: { code: "FileError", message: "missing" } } as const;

const clones = host<App, Act, null, Snap>({
  open() {
    trial += 1;
    const { pull, bridge } = setUp();
    const stats: App["stats"] = [];
    const registers: App["registers"] = [];

    bridge.answer("files.stat", () => new Promise((resolve) => stats.push(() => resolve(MISSING))));
    bridge.answer("dispatch", () => new Promise((resolve) => registers.push(resolve)));
    // SAFETY: a terminal id is a branded string the Host makes up.
    bridge.answerOk("terminal.open", { terminalId: "t-clone" } as RequestOutput<"terminal.open">);

    return {
      pull: { ...pull, repo: { owner: "acme", name: `atlas-${trial}` } },
      bridge,
      stats,
      registers,
    };
  },
  async act(app, a) {
    const git = app.bridge.feeds("terminal").at(-1)?.listener;

    switch (a.op) {
      case "clone":
        void cloneOn(
          { hostKey: "h1", label: "Studio", homeDir: "/home/h1" },
          app.pull,
          "github.com"
        );
        break;
      case "stat":
        app.stats.shift()?.();
        break;
      case "held":
        forgetClone(app.pull);
        break;
      case "exit":
        git?.items([Items.Exit({ code: a.code })]);
        break;
      case "lost":
        git?.end?.({ code: "Unavailable", message: "host went away" });
        break;
      case "registered":
        app.registers.shift()?.(a.ok ? SENT : REFUSED);
        break;
    }

    await flush();

    return null;
  },
  observe: (app) => ({
    looking: app.stats.length,
    opened: app.bridge.sent("terminal.open").length,
    registers: app.bridge
      .sent("dispatch")
      .filter(({ command }) => Predicate.isTagged(command, "RegisterWorkspace")).length,
  }),
  async close(app) {
    for (const resolve of app.stats.splice(0)) resolve();

    for (const resolve of app.registers.splice(0)) resolve(SENT);

    await flush();
    clearClones();
    drawers.setState({}, true);
    standInBridge(null);
  },
});

type Phase = "idle" | "locating" | "cloning" | "registering" | "added" | "failed";

interface State {
  phase: Phase;
  /** A Workspace came to hold the repository while git ran. */
  held: boolean;
  looking: number;
  opened: number;
  registers: number;
  /** RegisterWorkspace requests not answered yet. */
  unanswered: number;
}

const clone = (s: State) => {
  if (s.phase !== "idle" && s.phase !== "failed") return;
  s.phase = "locating";
  s.held = false;
  s.looking += 1;
};

const located = (s: State) => {
  s.looking -= 1;

  if (s.phase !== "locating") return;
  s.phase = "cloning";
  s.opened += 1;
};

const exited = (s: State, code: number) => {
  if (code !== 0 || s.held) {
    s.phase = code === 0 ? "idle" : "failed";

    return;
  }

  s.phase = "registering";
  s.registers += 1;
  s.unanswered += 1;
};

const registered = (s: State, ok: boolean) => {
  s.unanswered -= 1;

  if (s.phase === "registering") s.phase = ok ? "added" : "failed";
};

const step = (s: State, a: Act) => {
  switch (a.op) {
    case "clone":
      return clone(s);
    case "stat":
      return located(s);
    case "held":
      if (s.phase === "cloning") s.held = true;
      else s.phase = "idle";

      return;
    case "exit":
      return exited(s, a.code);
    case "lost":
      s.phase = "failed";

      return;
    case "registered":
      return registered(s, a.ok);
  }
};

export default test<Act, State, { clones: typeof clones }>({
  id: "review-clone",
  maxSteps: 14,
  hosts: { clones },
  state: () => ({ phase: "idle", held: false, looking: 0, opened: 0, registers: 0, unanswered: 0 }),
  choices(w): Choice<Act>[] {
    const s = w.state;
    const out: Choice<Act>[] = [choice<Act>({ op: "clone" }, 3), choice<Act>({ op: "held" }, 2)];

    if (s.looking > 0) out.push(choice<Act>({ op: "stat" }, 3));

    if (s.phase === "cloning") {
      out.push(choice<Act>({ op: "exit", code: 0 }, 3));
      out.push(choice<Act>({ op: "exit", code: 128 }));
      out.push(choice<Act>({ op: "lost" }));
    }

    if (s.unanswered > 0) {
      out.push(choice<Act>({ op: "registered", ok: true }, 2));
      out.push(choice<Act>({ op: "registered", ok: false }));
    }

    return out;
  },
  act(w, a) {
    step(w.state, a);
    w.hosts.clones.send(a);
  },
  check(w) {
    const snap = w.snapshots.clones;

    expect(snap.looking, "a-free-folder-is-looked-for-once-at-a-time").toEqual(w.state.looking);
    expect(snap.opened, "git-runs-once-per-clone-never-after-a-workspace-holds-it").toEqual(
      w.state.opened
    );
    expect(snap.registers, "a-folder-a-workspace-holds-is-never-added-again").toEqual(
      w.state.registers
    );
  },
});
