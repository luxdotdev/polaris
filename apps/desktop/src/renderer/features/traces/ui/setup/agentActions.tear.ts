/**
 * Setup's agent actions under interleavings (15-5, ADR 0143): asks and set-ups for two sessions
 * clicked in any order, each step answering, refusing, rejecting or throwing before it returns.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import { SessionId } from "@polaris/protocol";
import type { Asked } from "./actions.ts";
import {
  clearSetupAgents,
  type Installed,
  type LastAction,
  runAsk,
  runSetUp,
  setupAgent,
} from "./agentActions.ts";

const KEYS = ["s1", "s2"] as const;

type Key = (typeof KEYS)[number];

type Step = "ask" | "install" | "start";

type How = "ok" | "no" | "throw";

const STARTED = SessionId.make("new");

const NOT_STARTED = "The skill is installed, but the agent session didn't start";

interface Pending {
  readonly key: Key;
  readonly step: Step;
  readonly settle: (how: How) => void;
}

interface App {
  readonly pending: Pending[];
}

type Act =
  | { readonly op: "ask" | "setUp"; readonly key: Key; readonly throwNow: boolean }
  | { readonly op: "settle"; readonly index: number; readonly how: How };

interface Shown {
  readonly phase: string;
  readonly last: LastAction | null;
  readonly tracing: SessionId | null;
}

interface Snap {
  /** As the store holds it; compared to the model's `Shown` by value. */
  readonly sessions: Readonly<
    Record<Key, { readonly phase: string; readonly last: unknown; readonly tracing: unknown }>
  >;
  readonly pending: ReadonlyArray<{ readonly key: Key; readonly step: Step }>;
}

const BOOM = new Error("boom");

/** A step that throws before it returns a promise. */
const throwNow = (): never => {
  throw BOOM;
};

/** A step's promise, settled by the model as `how` says. */
const held = <A>(app: App, key: Key, step: Step, answers: Record<"ok" | "no", A>) =>
  new Promise<A>((resolve, reject) => {
    app.pending.push({
      key,
      step,
      settle: (how) => (how === "throw" ? reject(BOOM) : resolve(answers[how])),
    });
  });

/** Lets each runner reach its next await. */
const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

const ASKED: Record<"ok" | "no", Asked> = {
  ok: { kind: "sent", sessionId: STARTED },
  no: { kind: "refused" },
};

const INSTALLED: Record<"ok" | "no", Installed> = {
  ok: { ok: true },
  no: { ok: false, message: "denied", fix: null },
};

const shownOf = (snapshot: ReturnType<typeof setupAgent>) => ({
  phase: String(snapshot.value),
  last: snapshot.context.last,
  tracing: snapshot.context.tracing,
});

const actions = host<App, Act, null, Snap>({
  open() {
    clearSetupAgents();

    return { pending: [] };
  },
  async act(app, a) {
    if (a.op === "settle") app.pending.splice(a.index, 1)[0]?.settle(a.how);
    else if (a.op === "ask")
      void runAsk(a.key, () => (a.throwNow ? throwNow() : held(app, a.key, "ask", ASKED)));
    else
      void runSetUp(a.key, {
        install: () => (a.throwNow ? throwNow() : held(app, a.key, "install", INSTALLED)),
        start: () => held(app, a.key, "start", { ok: STARTED, no: null }),
      });

    await flush();

    return null;
  },
  observe: (app) => ({
    sessions: {
      s1: shownOf(setupAgent("s1")),
      s2: shownOf(setupAgent("s2")),
    },
    pending: app.pending.map(({ key, step }) => ({ key, step })),
  }),
  async close(app) {
    for (const p of app.pending.splice(0)) p.settle("no");
    await flush();
    clearSetupAgents();
  },
});

interface State {
  sessions: Record<Key, Shown>;
  pending: Array<{ key: Key; step: Step }>;
}

const failed = (how: How, no: string): LastAction => ({
  by: "setUp",
  outcome: { kind: "failed", message: how === "throw" ? BOOM.message : no, fix: null },
});

/** What settling `step` the way `how` says leaves the session showing. */
const after = (state: State, key: Key, step: Step, how: How) => {
  const { tracing } = state.sessions[key];

  const idle = (last: LastAction) => {
    const started = last.outcome.kind === "started" ? last.outcome.sessionId : null;

    state.sessions[key] = { phase: "idle", last, tracing: started ?? tracing };
  };

  if (step === "ask")
    return idle({
      by: "ask",
      outcome: how === "throw" ? { kind: "failed", message: BOOM.message } : ASKED[how],
    });

  if (step === "install" && how === "ok") {
    state.sessions[key] = { phase: "starting", last: null, tracing };
    state.pending.push({ key, step: "start" });

    return undefined;
  }

  if (step === "install") return idle(failed(how, "denied"));

  return idle(
    how === "ok"
      ? { by: "setUp", outcome: { kind: "started", sessionId: STARTED } }
      : failed(how, NOT_STARTED)
  );
};

export default test<Act, State, { actions: typeof actions }>({
  id: "traces-setup-agent-actions",
  maxSteps: 12,
  hosts: { actions },
  state: () => ({
    sessions: {
      s1: { phase: "idle", last: null, tracing: null },
      s2: { phase: "idle", last: null, tracing: null },
    },
    pending: [],
  }),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = KEYS.flatMap((key) => [
      choice<Act>({ op: "ask", key, throwNow: false }, 3),
      choice<Act>({ op: "setUp", key, throwNow: false }, 3),
      choice<Act>({ op: "ask", key, throwNow: true }, 1),
      choice<Act>({ op: "setUp", key, throwNow: true }, 1),
    ]);

    for (let index = 0; index < w.snapshots.actions.pending.length; index++)
      for (const how of ["ok", "no", "throw"] as const)
        out.push(choice<Act>({ op: "settle", index, how }, how === "ok" ? 3 : 1));

    return out;
  },
  act(w, a) {
    if (a.op === "settle") {
      const [settled] = w.state.pending.splice(a.index, 1);

      if (settled !== undefined) after(w.state, settled.key, settled.step, a.how);
    } else {
      const shown = w.state.sessions[a.key];
      // A started setup is final: only an ask runs after it.
      const runs = shown.phase === "idle" && (a.op === "ask" || shown.tracing === null);
      const step = a.op === "ask" ? "ask" : "install";

      if (runs && a.throwNow) {
        w.state.sessions[a.key] = { ...shown, phase: "idle", last: null };
        after(w.state, a.key, step, "throw");
      } else if (runs) {
        w.state.sessions[a.key] = {
          phase: a.op === "ask" ? "asking" : "installing",
          last: null,
          tracing: shown.tracing,
        };
        w.state.pending.push({ key: a.key, step });
      }
    }

    w.hosts.actions.send(a);
  },
  check(w) {
    const snap = w.snapshots.actions;

    expect(snap.sessions, "each-session-shows-its-own-last-action").toEqual(w.state.sessions);
    expect(snap.pending, "only-the-actions-the-user-started-are-asked").toEqual(w.state.pending);

    for (const key of KEYS)
      expect(
        snap.pending.filter((p) => p.key === key).length <= 1,
        "one-action-at-a-time-per-session"
      ).toEqual(true);
  },
});
