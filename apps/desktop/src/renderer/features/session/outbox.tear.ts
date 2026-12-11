/**
 * The outbox runner (`outboxRunner.ts`) over the real session UI store, against a fake Daemon: the
 * view comes and goes, the feed sends Snapshots and older pages, dispatches answer in any order,
 * and a follow-up's Turn may start before its dispatch answers (finding 10-1).
 */
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import { TurnId } from "@polaris/protocol";
import { createStore } from "zustand/vanilla";
import type { RequestOutput, Result } from "../../../shared/api.ts";
import { session, sessionId, turnWith } from "../../store/fixtures.testing.ts";
import { asPlain } from "../../store/plain.ts";
import { emptySessionModel, type TurnView } from "../../store/sessionModel.ts";
import { type AppState, type AppStore, initialState, sessionKey } from "../../store/store.ts";
import { installFakeBridge } from "../../test/bridge.testing.ts";
import { standInBridge } from "../bridge.ts";
import { queuedOutgoing } from "./model/outbox.ts";
import { holdOutbox, kickOutbox } from "./outboxRunner.ts";
import { patchSessionUi, readSessionUi } from "./state.ts";

const HOST = "h";

type Ack = Result<RequestOutput<"dispatch">>;

const ACCEPTED: Ack = { ok: true, value: { sequence: null } };

/** A SendTurn the Daemon received: it may start its Turn before answering. */
interface Received {
  resolve: ((result: Ack) => void) | null;
  /** null until the Daemon decides; a started Turn means it was accepted. */
  accepted: boolean | null;
  started: boolean;
}

interface OutboxApp {
  readonly uiKey: string;
  readonly store: AppStore;
  /** The Daemon's Turns, by index; the last may be working. */
  daemon: Array<"working" | "completed">;
  received: Received[];
  queued: number;
  release: (() => void) | null;
  feeds: number;
}

type Act =
  | { op: "queue" }
  | { op: "mount" }
  | { op: "unmount" }
  | { op: "endTurn" }
  | { op: "start"; index: number }
  | { op: "answer"; index: number; ok: boolean }
  | { op: "snapshot" }
  | { op: "older" };

interface Snap {
  mounted: boolean;
  feedOpen: boolean;
  idle: boolean;
  queued: number;
  started: number;
  /** Received and not yet answered. */
  unanswered: number[];
  /** Received, not refused and not started. */
  startable: number[];
  outbox: ReadonlyArray<string>;
}

let trial = 0;

/** Lets a settled dispatch run its `then`. */
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const view = (index: number, status: "working" | "completed"): TurnView => ({
  turn: turnWith({ id: TurnId.make(`t${index}`), index, status }),
  items: [],
  live: new Map(),
  subagents: [],
});

const key = sessionKey(HOST, sessionId);

/** The feed shows Turns `from` onward, as the Daemon has them now. */
const feedFrom = (app: OutboxApp, from: number) => {
  if (app.feeds === 0) return;
  const turns = app.daemon.flatMap((status, index) => (index >= from ? [view(index, status)] : []));
  const state = app.daemon.at(-1) === "working" ? "working" : "idle";

  app.store.setState((s) => ({
    sessions: {
      ...s.sessions,
      [key]: { ...emptySessionModel, session: { ...asPlain(session), state }, turns },
    },
  }));
};

const loadedFrom = (app: OutboxApp) =>
  app.store.getState().sessions[key]?.turns[0]?.turn.index ?? 0;

/** A Snapshot: the last page of two Turns. */
const snapshot = (app: OutboxApp) => feedFrom(app, Math.max(0, app.daemon.length - 2));

const connectionOf = (app: OutboxApp) => ({
  store: app.store,
  openSession: () => {
    app.feeds++;
    snapshot(app);

    return () => void app.feeds--;
  },
});

const outbox = host<OutboxApp, Act, null, Snap>({
  open() {
    const app: OutboxApp = {
      uiKey: `outbox-tear-${++trial}`,
      store: createStore<AppState>(() => initialState),
      daemon: ["completed", "completed", "working"],
      received: [],
      queued: 0,
      release: null,
      feeds: 0,
    };

    const bridge = installFakeBridge();

    bridge.answer("dispatch", () => {
      const received: Received = { resolve: null, accepted: null, started: false };

      app.received.push(received);

      return new Promise<Ack>((resolve) => {
        received.resolve = resolve;
      });
    });

    return app;
  },
  async act(app, a) {
    const connection = connectionOf(app);

    switch (a.op) {
      case "mount":
        app.release ??= holdOutbox(connection, HOST, app.uiKey, sessionId);
        break;
      case "unmount":
        app.release?.();
        app.release = null;
        break;
      case "queue":
        app.queued++;
        patchSessionUi(app.uiKey, (ui) => ({ outbox: [...ui.outbox, queuedOutgoing("next", [])] }));
        kickOutbox(connection, HOST, app.uiKey, sessionId);

        break;
      case "endTurn":
        app.daemon[app.daemon.length - 1] = "completed";
        feedFrom(app, loadedFrom(app));

        break;
      case "start": {
        const received = app.received[a.index]!;

        received.accepted = true;
        received.started = true;
        app.daemon.push("working");
        feedFrom(app, loadedFrom(app));

        break;
      }

      case "answer": {
        const received = app.received[a.index]!;
        const resolve = received.resolve!;

        received.resolve = null;
        received.accepted ??= a.ok;
        resolve(
          received.accepted ? ACCEPTED : { ok: false, error: { code: "Refused", message: "no" } }
        );
        await tick();
        break;
      }

      case "snapshot":
        snapshot(app);
        break;
      case "older":
        feedFrom(app, 0);
        break;
    }

    return null;
  },
  observe(app) {
    return {
      mounted: app.release !== null,
      feedOpen: app.feeds > 0,
      idle: app.daemon.at(-1) !== "working",
      queued: app.queued,
      started: app.received.filter((r) => r.started).length,
      unanswered: app.received.flatMap((r, i) => (r.resolve === null ? [] : [i])),
      startable: app.received.flatMap((r, i) => (r.accepted !== false && !r.started ? [i] : [])),
      outbox: readSessionUi(app.uiKey).outbox.map((e) => e.status),
    };
  },
  async close(app) {
    for (const r of app.received) r.resolve?.(ACCEPTED);
    await tick();
    app.release?.();
    standInBridge(null);
    patchSessionUi(app.uiKey, () => ({ outbox: [], recall: null }));
  },
});

export default test<Act, null, { outbox: typeof outbox }>({
  id: "session-outbox-runner",
  maxSteps: 14,
  hosts: { outbox },
  state: () => null,
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.outbox;

    const out: Choice<Act>[] = [
      choice<Act>({ op: snap.mounted ? "unmount" : "mount" }, 2),
      choice<Act>({ op: "snapshot" }),
      choice<Act>({ op: "older" }),
    ];

    if (snap.mounted) out.push(choice<Act>({ op: "queue" }, 3));

    if (!snap.idle) out.push(choice<Act>({ op: "endTurn" }, 2));

    // The Daemon starts a received follow-up's Turn once no Turn is working.
    if (snap.idle)
      for (const index of snap.startable) out.push(choice<Act>({ op: "start", index }, 2));

    for (const index of snap.unanswered) {
      out.push(choice<Act>({ op: "answer", index, ok: true }, 2));
      out.push(choice<Act>({ op: "answer", index, ok: false }));
    }

    return out;
  },
  act(w, a) {
    w.hosts.outbox.send(a);
  },
  check(w) {
    const snap = w.snapshots.outbox;
    const inFlight = snap.outbox.filter((s) => s === "sending" || s === "sent").length;
    const settled = snap.queued - snap.outbox.length;
    const waiting = snap.outbox.includes("waiting");

    assert(inFlight <= 1, "one-follow-up-in-flight");

    assert(snap.outbox.every((s) => s === "failed") || snap.feedOpen, "feed-open-while-on-its-way");

    // Every follow-up whose Turn started has left the outbox once it was answered, and no other has.
    if (snap.unanswered.length === 0) expect(settled, "settled-iff-started").toEqual(snap.started);

    // Shown or not, a waiting follow-up goes once the session takes a Turn.
    if (snap.idle && snap.unanswered.length === 0 && snap.startable.length === 0)
      assert(!waiting, "waiting-sent-when-idle");
  },
});
