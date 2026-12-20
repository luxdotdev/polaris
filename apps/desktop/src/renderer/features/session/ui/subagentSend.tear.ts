/**
 * A Polaris Subagent's steers under interleavings (12-5): steers and retries by the pane's one
 * send mode, the gate shutting, its Turn ending, the pane unmounting and replies in any order.
 */
import { assert, choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import { SessionId, TurnId } from "@polaris/protocol";
import { Match, Predicate } from "effect";
import { createStore } from "zustand/vanilla";
import type { RequestOutput, Result } from "../../../../shared/api.ts";
import { session as sessionFixture, turnWith } from "../../../store/fixtures.testing.ts";
import { asPlain } from "../../../store/plain.ts";
import { emptySessionModel, type TurnView } from "../../../store/sessionModel.ts";
import { type AppState, type AppStore, initialState, sessionKey } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { holdOutbox, stopOutboxRunners } from "../outboxRunner.ts";
import { patchSessionUi, readSessionUi } from "../state.ts";
import {
  retrySteer,
  type SteerAt,
  steerInto,
  steerRetryOf,
  subagentSendMode,
} from "./subagentSend.ts";

const HOST = "steer-host";

const SESSION = SessionId.make("s-neon");

type Ack = Result<RequestOutput<"dispatch">>;

interface Received {
  readonly kind: "steer" | "turn";
  resolve: ((ack: Ack) => void) | null;
}

interface App {
  readonly key: string;
  readonly store: AppStore;
  working: boolean;
  gate: boolean;
  steers: boolean;
  release: (() => void) | null;
  feeds: number;
  readonly received: Received[];
  /** Dispatches each click sent. */
  readonly clicks: number[];
}

type Act =
  | { readonly op: "steer" }
  | { readonly op: "retry"; readonly at: number }
  | { readonly op: "answer"; readonly index: number; readonly ok: boolean }
  | { readonly op: "endTurn" }
  | { readonly op: "gate" }
  | { readonly op: "listing" }
  | { readonly op: "unmount" };

interface Snap {
  readonly mounted: boolean;
  readonly feedOpen: boolean;
  readonly working: boolean;
  readonly unanswered: number[];
  readonly outbox: ReadonlyArray<{ readonly status: string; readonly asTurn: boolean }>;
  readonly clicks: number[];
  readonly received: ReadonlyArray<"steer" | "turn">;
  /** What the button of a failed row did on the last retry, and what the mode asked for. */
  readonly lastRetry: { readonly sent: string | null; readonly asked: string } | null;
}

let trial = 0;

let lastRetry: Snap["lastRetry"] = null;

const turns = (app: App): ReadonlyArray<TurnView> => [
  {
    turn: turnWith({
      id: TurnId.make("c0"),
      index: 0,
      status: app.working ? "working" : "completed",
    }),
    items: [],
    live: new Map(),
    subagents: [],
  },
];

const feed = (app: App) =>
  app.store.setState((s) => ({
    sessions: {
      ...s.sessions,
      [sessionKey(HOST, SESSION)]: {
        ...emptySessionModel,
        synchronized: true,
        session: { ...asPlain(sessionFixture), id: SESSION, state: "working" },
        turns: turns(app),
      },
    },
  }));

const atOf = (app: App): SteerAt => ({
  connection: {
    store: app.store,
    openSession: () => {
      app.feeds++;

      return () => void app.feeds--;
    },
  },
  hostKey: HOST,
  key: app.key,
  session: SESSION,
});

/** The pane's mode now: SessionState says working throughout, as a Subagent's often does. */
const modeOf = (app: App) =>
  subagentSendMode({
    away: app.gate ? null : "Catching up on its transcript…",
    working: true,
    steer: app.steers ? "yes" : "checking",
    turnRunning: app.working,
  });

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const steers = host<App, Act, null, Snap>({
  open() {
    const app: App = {
      key: `steer-tear-${++trial}`,
      store: createStore<AppState>(() => initialState),
      working: true,
      gate: true,
      steers: false,
      release: null,
      feeds: 0,
      received: [],
      clicks: [],
    };

    const bridge = installFakeBridge();

    bridge.answer("dispatch", ({ command }) => {
      const received: Received = {
        kind: Predicate.isTagged(command, "Steer") ? "steer" : "turn",
        resolve: null,
      };

      app.received.push(received);

      return new Promise<Ack>((resolve) => {
        received.resolve = resolve;
      });
    });
    feed(app);
    app.release = holdOutbox(atOf(app).connection, HOST, app.key, SESSION);
    lastRetry = null;

    return app;
  },
  async act(app, a) {
    const before = app.received.length;

    switch (a.op) {
      case "steer":
        steerInto(atOf(app), turns(app), "c0", `steer ${before}`);
        app.clicks.push(app.received.length - before);
        break;
      case "retry": {
        const row = readSessionUi(app.key).outbox[a.at]!;
        const retry = steerRetryOf(modeOf(app));
        const gate = app.gate;

        retrySteer(atOf(app), {
          retry,
          id: row.id,
          text: row.text,
          turns: turns(app),
          still: () => gate,
        });
        app.clicks.push(app.received.length - before);
        lastRetry = { sent: app.received.at(before)?.kind ?? null, asked: retry._tag };
        break;
      }

      case "answer": {
        const received = app.received[a.index]!;
        const resolve = received.resolve!;

        received.resolve = null;
        resolve(
          a.ok
            ? { ok: true, value: { sequence: null } }
            : { ok: false, error: { code: "Conflict", message: "busy" } }
        );
        await tick();
        break;
      }

      case "endTurn":
        app.working = false;
        feed(app);
        break;
      case "gate":
        app.gate = !app.gate;
        break;
      case "listing":
        app.steers = true;
        break;
      case "unmount":
        app.release?.();
        app.release = null;
        break;
    }

    return null;
  },
  observe: (app) => ({
    mounted: app.release !== null,
    feedOpen: app.feeds > 0,
    working: app.working,
    unanswered: app.received.flatMap((r, i) => (r.resolve === null ? [] : [i])),
    outbox: readSessionUi(app.key).outbox.map((e) => ({
      status: e.status,
      asTurn: e.asTurn === true,
    })),
    clicks: [...app.clicks],
    received: app.received.map((r) => r.kind),
    lastRetry,
  }),
  async close(app) {
    for (const r of app.received) r.resolve?.({ ok: true, value: { sequence: null } });
    await tick();
    app.release?.();
    patchSessionUi(app.key, () => ({ outbox: [] }));
    stopOutboxRunners();
    standInBridge(null);
  },
});

export default test<Act, null, { steers: typeof steers }>({
  id: "session-subagent-steer",
  maxSteps: 16,
  hosts: { steers },
  state: () => null,
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.steers;
    const out: Choice<Act>[] = [choice<Act>({ op: "gate" }), choice<Act>({ op: "listing" })];

    if (snap.mounted) {
      out.push(choice<Act>({ op: "unmount" }));

      if (snap.working) out.push(choice<Act>({ op: "steer" }, 2));
      snap.outbox.forEach((e, at) => {
        if (e.status === "failed") out.push(choice<Act>({ op: "retry", at }, 3));
      });
    }

    if (snap.working) out.push(choice<Act>({ op: "endTurn" }));

    for (const index of snap.unanswered) {
      out.push(choice<Act>({ op: "answer", index, ok: true }, 2));
      out.push(choice<Act>({ op: "answer", index, ok: false }, 2));
    }

    return out;
  },
  act(w, a) {
    w.hosts.steers.send(a);
  },
  check(w) {
    const snap = w.snapshots.steers;
    const sending = snap.outbox.filter((e) => e.status === "sending").length;

    assert(
      snap.clicks.every((n) => n <= 1),
      "one-dispatch-per-click"
    );
    // A claimed row always went: no row is left sending without its dispatch in flight.
    assert(sending <= snap.unanswered.length, "never-stranded-sending");

    const onItsWay = snap.outbox.some((e) => e.status !== "failed");

    assert(snap.mounted || onItsWay || !snap.feedOpen, "feed-let-go-once-settled");

    if (snap.lastRetry !== null) {
      const { sent, asked } = snap.lastRetry;

      const expected = Match.value(asked).pipe(
        Match.when("Steer", () => "steer"),
        Match.when("AsTurn", () => "turn"),
        Match.orElse(() => null)
      );

      expect(sent === null || sent === expected, "retry-does-what-its-button-says").toEqual(true);
    }
  },
});
