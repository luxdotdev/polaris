/**
 * Tear model for Requests' agent hand-offs (08-3, ADR 0143): the ask and the tracing setup clicked
 * twice in one round, from Requests or Traces, the cards unmounted and shown again, and replies
 * landing, refused or thrown in any order.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import { SessionId } from "@polaris/protocol";
import { placementOf } from "../../../traces/model/agentSetup.ts";
import { fixtureAppState, HOST } from "../../../traces/preview/appState.ts";
import { FIXTURE_SESSION } from "../../../traces/preview/fixtures.ts";
import type { Asked, SetupPlace } from "../../../traces/ui/setup/actions.ts";
import {
  type Installed,
  runSetUp,
  setupAgent,
  setupAgentKey,
  setupInputOf,
} from "../../../traces/ui/setup/agentActions.ts";
import { noSpansLineOf, SetUpLine, setupAgentViewOf } from "../../../traces/ui/setup/agentView.ts";
import { askFacts, askViewOf, AskLine, resetHandoffs, runAsk } from "./handoff.ts";

const AT = { hostKey: HOST, sessionId: FIXTURE_SESSION };

const STARTED = SessionId.make("s-tracing");

const placeOf = (): SetupPlace => {
  const model = fixtureAppState().hostModels[HOST];
  const session = model?.sessions.get(FIXTURE_SESSION)?.session;

  if (model === undefined || session === undefined) throw new Error("no fixture session");

  return {
    hostKey: HOST,
    workspaceId: session.workspaceId,
    session,
    placement: placementOf(session, model.reviewCheckouts.values()),
  };
};

interface AskCall {
  resolve: (asked: Asked) => void;
  done: Promise<unknown>;
}

type How = "ok" | "no" | "throw";

/** A setup step out: install, then start, each settled by the model. */
interface SetupCall {
  step: "install" | "installed" | "start";
  settle: (how: How) => void;
  done: Promise<void>;
}

interface App {
  readonly place: SetupPlace;
  /** Whether the cards are on screen; a click needs them shown, a reply never does. */
  shown: boolean;
  readonly asks: AskCall[];
  readonly setups: SetupCall[];
  /** The model's own record: the last ask that settled, and every setup step reported. */
  lastAsked: Asked["kind"] | null;
  askCalls: number;
  setupCalls: number;
  installed: number;
  started: number;
  /** The ask task ran after a session already had the request. */
  askedAgain: boolean;
}

const handedOff = (kind: Asked["kind"] | null) =>
  kind === "steered" || kind === "sent" || kind === "started";

type Act =
  | { readonly op: "ask"; readonly stale: boolean }
  | { readonly op: "answerAsk"; readonly kind: Asked["kind"] }
  | { readonly op: "setUp"; readonly stale: boolean; readonly from: "requests" | "traces" }
  | { readonly op: "install"; readonly how: How }
  | { readonly op: "start"; readonly how: How }
  | { readonly op: "hide" }
  | { readonly op: "show" };

interface Snap {
  readonly asksOut: number;
  readonly setupsOut: number;
  readonly askLine: AskLine["_tag"];
  readonly canAsk: boolean;
  readonly lastAsked: Asked["kind"] | null;
  readonly setup: string;
  readonly session: SessionId | null;
  readonly canSetUp: boolean;
  readonly setupCalls: number;
  readonly started: number;
  readonly askedAgain: boolean;
}

/** `stale`: a click from a render before the last change, so the button's gate is skipped. */
const ask = (app: App, stale: boolean) => {
  if (!app.shown || (!stale && !askViewOf(askFacts(AT), true).canAsk)) return;
  const call: AskCall = { resolve: () => undefined, done: Promise.resolve() };
  let ran = false;

  // The store runs the task at once or never; only a task that ran is a call out.
  call.done = runAsk(AT, app.place, WRITE, () => {
    ran = true;
    app.askCalls++;

    if (handedOff(app.lastAsked)) app.askedAgain = true;

    return new Promise<Asked>((r) => (call.resolve = r));
  });

  if (ran) app.asks.push(call);
};

const WRITE = "Write requests";

const answerAsk = async (app: App, kind: Asked["kind"]) => {
  const call = app.asks.shift();

  if (call === undefined) return;
  call.resolve(
    kind === "refused" || kind === "waiting" ? { kind } : { kind, sessionId: FIXTURE_SESSION }
  );
  await call.done;
  app.lastAsked = kind;
};

/** Requests' no-spans card and Traces' setup card read one store on one key (08-3, 15-5). */
const KEY = setupAgentKey(AT.hostKey, AT.sessionId);

const setupView = () => setupAgentViewOf(setupInputOf(setupAgent(KEY), "start"));

const BOOM = new Error("boom");

const held = <A>(call: SetupCall, step: "install" | "start", answers: Record<"ok" | "no", A>) =>
  new Promise<A>((resolve, reject) => {
    call.step = step;
    call.settle = (how) => (how === "throw" ? reject(BOOM) : resolve(answers[how]));
  });

const INSTALLED: Record<"ok" | "no", Installed> = {
  ok: { ok: true },
  no: { ok: false, message: "No skill", fix: null },
};

/** Lets the runner reach its next await. */
const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

/** Either card's button; `from` only names which, since both run the same setup. */
const setUp = (app: App, stale: boolean) => {
  if (!app.shown || (!stale && !setupView().canSetUp)) return;
  const call: SetupCall = { step: "install", settle: () => undefined, done: Promise.resolve() };
  let ran = false;

  call.done = runSetUp(KEY, {
    install: () => {
      ran = true;
      app.setupCalls++;

      return held(call, "install", INSTALLED);
    },
    start: () => held(call, "start", { ok: STARTED, no: null }),
  });

  if (ran) app.setups.push(call);
};

const settle = async (app: App, step: "install" | "start", how: How) => {
  const call = app.setups[0];

  if (call === undefined || call.step !== step) return;
  // Taken at once, so a second settle in the same round finds nothing to settle.
  const ends = step === "start" || how !== "ok";

  if (ends) app.setups.shift();
  else call.step = "installed";

  if (step === "start" && how === "ok") app.started++;

  if (step === "install" && how === "ok") app.installed++;

  call.settle(how);
  await flush();
  await (ends ? call.done : undefined);
};

const handoffHost = host<App, Act, null, Snap>({
  open: () => {
    resetHandoffs();

    return {
      place: placeOf(),
      shown: true,
      asks: [],
      setups: [],
      lastAsked: null,
      askCalls: 0,
      setupCalls: 0,
      installed: 0,
      started: 0,
      askedAgain: false,
    };
  },
  async act(app, a) {
    switch (a.op) {
      case "ask":
        ask(app, a.stale);
        break;
      case "answerAsk":
        await answerAsk(app, a.kind);
        break;
      case "setUp":
        setUp(app, a.stale);
        break;
      case "install":
      case "start":
        await settle(app, a.op, a.how);
        break;
      case "hide":
        app.shown = false;
        break;
      case "show":
        app.shown = true;
        break;
    }

    return null;
  },
  observe: (app) => {
    const view = askViewOf(askFacts(AT), true);
    const snapshot = setupAgent(KEY);
    const line = noSpansLineOf(setupInputOf(snapshot, "start"));
    const ended = SetUpLine.$is("Ended")(line) ? line.outcome : null;

    return {
      asksOut: app.asks.length,
      setupsOut: app.setups.length,
      askLine: view.line._tag,
      canAsk: view.canAsk,
      lastAsked: app.lastAsked,
      setup: String(snapshot.value),
      session: ended?.kind === "started" ? ended.sessionId : null,
      canSetUp: setupView().canSetUp,
      setupCalls: app.setupCalls,
      started: app.started,
      askedAgain: app.askedAgain,
    };
  },
  async close(app) {
    for (const call of app.asks.splice(0)) {
      call.resolve({ kind: "refused" });
      await call.done;
    }

    for (const call of app.setups.splice(0)) {
      call.settle("no");
      await flush();
      call.settle("no");
      await call.done;
    }

    resetHandoffs();
  },
});

const ASKED: ReadonlyArray<Asked["kind"]> = ["steered", "sent", "started", "waiting", "refused"];

export default test<Act, Record<never, never>, { handoff: typeof handoffHost }>({
  id: "requests-handoff",
  maxSteps: 16,
  concurrency: 2,
  hosts: { handoff: handoffHost },
  state: () => ({}),
  choices(w): Choice<Act>[] {
    const s = w.snapshots.handoff;

    const out: Choice<Act>[] = [
      choice<Act>({ op: "ask", stale: false }, 3),
      choice<Act>({ op: "ask", stale: true }, 1),
      choice<Act>({ op: "setUp", stale: false, from: "requests" }, 2),
      choice<Act>({ op: "setUp", stale: false, from: "traces" }, 2),
      choice<Act>({ op: "setUp", stale: true, from: "requests" }, 1),
      choice<Act>({ op: "setUp", stale: true, from: "traces" }, 1),
      choice<Act>({ op: "hide" }, 1),
      choice<Act>({ op: "show" }, 2),
    ];

    if (s.asksOut > 0)
      for (const kind of ASKED) out.push(choice<Act>({ op: "answerAsk", kind }, 1));

    if (s.setupsOut > 0)
      for (const how of ["ok", "no", "throw"] as const) {
        out.push(choice<Act>({ op: "install", how }, how === "ok" ? 2 : 1));
        out.push(choice<Act>({ op: "start", how }, how === "ok" ? 2 : 1));
      }

    return out;
  },
  act(w, a) {
    w.hosts.handoff.send(a);
  },
  check(w) {
    const s = w.snapshots.handoff;
    const settled = s.asksOut === 0 && handedOff(s.lastAsked);

    // One ask and one setup out per Agent Session, even with two clicks in one round.
    expect(s.asksOut <= 1 && s.setupsOut <= 1, "one-handoff-out").toEqual(true);
    // The line says what the model saw last, wherever the card was when the reply landed.
    expect(s.askLine === "Asking", "asking-only-while-out").toEqual(s.asksOut === 1);
    expect(s.askLine === "HandedOff", "handed-off-is-final").toEqual(settled);
    expect(s.canAsk, "ask-offered-until-handed-off").toEqual(s.asksOut === 0 && !settled);
    expect(s.askedAgain, "never-asked-again").toEqual(false);
    // Tracing starts at most one agent session, and the link is to the one it started.
    expect(s.started <= 1, "one-tracing-session").toEqual(true);
    expect(s.session, "link-to-the-started-session").toEqual(s.started === 1 ? STARTED : null);
    expect(s.canSetUp, "setup-offered-until-started").toEqual(s.setupsOut === 0 && s.started === 0);
    // A step that refuses or throws ends the setup; it never stays installing or starting.
    expect(s.setup !== "idle", "running-only-while-a-step-is-out").toEqual(s.setupsOut === 1);
  },
});
