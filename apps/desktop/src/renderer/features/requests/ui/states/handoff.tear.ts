/**
 * Tear model for Requests' agent hand-offs (08-3, ADR 0143): the ask and the tracing setup clicked
 * twice in one round, the cards unmounted and shown again, and replies landing in any order.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import { SessionId } from "@polaris/protocol";
import { placementOf } from "../../../traces/model/agentSetup.ts";
import { fixtureAppState, HOST } from "../../../traces/preview/appState.ts";
import { FIXTURE_SESSION } from "../../../traces/preview/fixtures.ts";
import type { Asked, SetupPlace, SetupProgress } from "../../../traces/ui/setup/actions.ts";
import {
  askFacts,
  askViewOf,
  AskLine,
  canSetUpTracing,
  resetHandoffs,
  runAsk,
  runTracingSetup,
  tracingSetup,
} from "./handoff.ts";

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

interface SetupCall {
  readonly report: (progress: SetupProgress) => void;
  readonly finish: () => void;
  readonly done: Promise<void>;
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
  | { readonly op: "setUp"; readonly stale: boolean }
  | { readonly op: "install"; readonly ok: boolean }
  | { readonly op: "start"; readonly ok: boolean }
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

const setUp = (app: App, stale: boolean) => {
  if (!app.shown || (!stale && !canSetUpTracing(tracingSetup(AT).value, true))) return;
  let report: SetupCall["report"] = () => undefined;
  let finish: () => void = () => undefined;
  let ran = false;

  const done = runTracingSetup(AT, app.place, (_place, r) => {
    ran = true;
    app.setupCalls++;
    report = r;
    r({ kind: "installing" });

    return new Promise<void>((f) => (finish = f));
  });

  if (ran) app.setups.push({ report: (p) => report(p), finish: () => finish(), done });
};

const settle = async (app: App, progress: SetupProgress) => {
  const call = app.setups.shift();

  if (call === undefined) return;
  call.report(progress);
  call.finish();
  await call.done;
};

const install = async (app: App, ok: boolean) => {
  const call = app.setups[0];

  if (call === undefined || app.installed >= app.setupCalls) return;

  if (!ok) return settle(app, { kind: "failed", message: "No skill", fix: null });
  app.installed++;
  call.report({ kind: "starting" });
};

const start = async (app: App, ok: boolean) => {
  if (app.setups[0] === undefined || app.installed < app.setupCalls) return;

  if (ok) app.started++;

  await settle(
    app,
    ok
      ? { kind: "started", sessionId: STARTED }
      : { kind: "failed", message: "No session", fix: null }
  );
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
        await install(app, a.ok);
        break;
      case "start":
        await start(app, a.ok);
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
    const setup = tracingSetup(AT);

    return {
      asksOut: app.asks.length,
      setupsOut: app.setups.length,
      askLine: view.line._tag,
      canAsk: view.canAsk,
      lastAsked: app.lastAsked,
      setup: setup.value,
      session: setup.context.sessionId,
      canSetUp: canSetUpTracing(setup.value, true),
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
      call.finish();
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
      choice<Act>({ op: "setUp", stale: false }, 3),
      choice<Act>({ op: "setUp", stale: true }, 1),
      choice<Act>({ op: "hide" }, 1),
      choice<Act>({ op: "show" }, 2),
    ];

    if (s.asksOut > 0)
      for (const kind of ASKED) out.push(choice<Act>({ op: "answerAsk", kind }, 1));

    if (s.setupsOut > 0)
      for (const ok of [true, false]) {
        out.push(choice<Act>({ op: "install", ok }, 2));
        out.push(choice<Act>({ op: "start", ok }, 2));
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
  },
});
