/**
 * The outbox runner (`outboxRunner.ts`) over the real session UI store, against a fake Daemon: the
 * view comes and goes, the feed sends Snapshots and older pages, dispatches answer in any order,
 * a follow-up's Turn may start before its dispatch answers, steers land or miss their Turn, and the
 * composer holds a recalled follow-up (finding 10-1).
 */
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import { TurnId, TurnItem } from "@polaris/protocol";
import { Predicate } from "effect";
import { createStore } from "zustand/vanilla";
import type { RequestOutput, Result } from "../../../shared/api.ts";
import { session, sessionId, turnWith } from "../../store/fixtures.testing.ts";
import { asPlain } from "../../store/plain.ts";
import { emptySessionModel, type TurnView } from "../../store/sessionModel.ts";
import { type AppState, type AppStore, initialState, sessionKey } from "../../store/store.ts";
import { installFakeBridge } from "../../test/bridge.testing.ts";
import { standInBridge } from "../bridge.ts";
import { queuedOutgoing, steerOutgoing } from "./model/outbox.ts";
import { holdOutbox, kickOutbox, sendSteer } from "./outboxRunner.ts";
import { patchSessionUi, readSessionUi, type StagedAttachment } from "./state.ts";

const HOST = "h";

type Ack = Result<RequestOutput<"dispatch">>;

const ACCEPTED: Ack = { ok: true, value: { sequence: null } };

/** A SendTurn (`turn`) or a Steer the Daemon received: it may start or land it before answering. */
interface Received {
  readonly kind: "turn" | "steer";
  /** A steer's text and its Turn's index. */
  readonly text: string;
  readonly turn: number;
  resolve: ((result: Ack) => void) | null;
  /** null until the Daemon decides; a started Turn or landed steer means it was accepted. */
  accepted: boolean | null;
  /** The Turn started, or the steer landed. */
  started: boolean;
}

interface DaemonTurn {
  status: "working" | "completed";
  readonly steers: string[];
}

interface OutboxApp {
  readonly uiKey: string;
  readonly store: AppStore;
  /** The Daemon's Turns, by index; the last may be working. */
  daemon: DaemonTurn[];
  steers: number;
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
  | { op: "older" }
  | { op: "steer" }
  /** By position in the outbox: entry ids aren't the same from run to run. */
  | { op: "retry"; at: number }
  | { op: "land"; index: number }
  | { op: "hold"; at: number }
  | { op: "unhold" };

interface Entry {
  readonly kind: "steer" | "queued";
  readonly status: string;
  readonly held: boolean;
}

interface Snap {
  mounted: boolean;
  feedOpen: boolean;
  idle: boolean;
  queued: number;
  started: number;
  /** Received and not yet answered. */
  unanswered: number[];
  /** Follow-ups received, not refused and not started. */
  startable: number[];
  /** Steers received, not refused and not landed, of the Turn working now. */
  landable: number[];
  outbox: ReadonlyArray<Entry>;
}

let trial = 0;

const outboxOf = (uiKey: string): ReadonlyArray<Entry> => {
  const { outbox, recall } = readSessionUi(uiKey);

  return outbox.map((e) => ({
    kind: e.kind,
    status: e.status,
    held: recall?.kind === "outbox" && recall.id === e.id,
  }));
};

/** Lets a settled dispatch run its `then`. */
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const view = (index: number, { status, steers }: DaemonTurn): TurnView => ({
  turn: turnWith({ id: TurnId.make(`t${index}`), index, status }),
  items: steers.map((text, n) => TurnItem.cases.UserMessage.make({ id: `u${index}-${n}`, text })),
  live: new Map(),
  subagents: [],
});

const key = sessionKey(HOST, sessionId);

/** The feed shows Turns `from` onward, as the Daemon has them now. */
const feedFrom = (app: OutboxApp, from: number) => {
  if (app.feeds === 0) return;
  const turns = app.daemon.flatMap((t, index) => (index >= from ? [view(index, t)] : []));
  const state = app.daemon.at(-1)?.status === "working" ? "working" : "idle";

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
      daemon: [
        { status: "completed", steers: [] },
        { status: "completed", steers: [] },
        { status: "working", steers: [] },
      ],
      steers: 0,
      received: [],
      queued: 0,
      release: null,
      feeds: 0,
    };

    const bridge = installFakeBridge();

    bridge.answer("dispatch", ({ command }) => {
      const steer = Predicate.isTagged(command, "Steer") ? command : null;

      const received: Received = {
        kind: steer === null ? "turn" : "steer",
        text: steer?.text ?? "",
        turn: app.daemon.length - 1,
        resolve: null,
        accepted: null,
        started: false,
      };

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
        app.daemon.at(-1)!.status = "completed";
        feedFrom(app, loadedFrom(app));

        break;
      case "start": {
        const received = app.received[a.index]!;

        received.accepted = true;
        received.started = true;
        app.daemon.push({ status: "working", steers: [] });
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
      case "steer":
      case "retry": {
        const turns = app.store.getState().sessions[key]?.turns ?? [];
        const live = turns.at(-1)!;
        const entry = steerOutgoing<StagedAttachment>(turns, live.turn.id, `steer ${++app.steers}`);

        const id = a.op === "retry" ? readSessionUi(app.uiKey).outbox[a.at]!.id : entry.id;

        sendSteer(connection, HOST, app.uiKey, sessionId, { ...entry, id });
        await tick();
        break;
      }

      case "land": {
        const received = app.received[a.index]!;

        received.accepted = true;
        received.started = true;
        app.daemon[received.turn]!.steers.push(received.text);
        feedFrom(app, loadedFrom(app));

        break;
      }

      case "hold": {
        const { id, text } = readSessionUi(app.uiKey).outbox[a.at]!;

        patchSessionUi(app.uiKey, () => ({ recall: { kind: "outbox", id, text } }));
        kickOutbox(connection, HOST, app.uiKey, sessionId);
        break;
      }

      case "unhold":
        patchSessionUi(app.uiKey, () => ({ recall: null }));
        kickOutbox(connection, HOST, app.uiKey, sessionId);
        break;
    }

    return null;
  },
  observe(app) {
    return {
      mounted: app.release !== null,
      feedOpen: app.feeds > 0,
      idle: app.daemon.at(-1)?.status !== "working",
      queued: app.queued,
      started: app.received.filter((r) => r.kind === "turn" && r.started).length,
      unanswered: app.received.flatMap((r, i) => (r.resolve === null ? [] : [i])),
      startable: app.received.flatMap((r, i) =>
        r.kind === "turn" && r.accepted !== false && !r.started ? [i] : []
      ),
      landable: app.received.flatMap((r, i) =>
        r.kind === "steer" &&
        r.accepted !== false &&
        !r.started &&
        r.turn === app.daemon.length - 1 &&
        app.daemon.at(-1)?.status === "working"
          ? [i]
          : []
      ),
      outbox: outboxOf(app.uiKey),
    };
  },
  async close(app) {
    for (const r of app.received) r.resolve?.(ACCEPTED);
    await tick();
    // Empty first, so the runner's last step lets go of its feed and leaves `runners`.
    patchSessionUi(app.uiKey, () => ({ outbox: [], recall: null }));

    if (app.release === null) kickOutbox(connectionOf(app), HOST, app.uiKey, sessionId);
    else app.release();
    standInBridge(null);
  },
});

export default test<Act, null, { outbox: typeof outbox }>({
  id: "session-outbox-runner",
  maxSteps: 18,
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

    // The composer steers the working Turn, and retries a failed steer while it still works.
    if (snap.mounted && !snap.idle) {
      out.push(choice<Act>({ op: "steer" }, 2));
      snap.outbox.forEach((e, at) => {
        if (e.kind === "steer" && e.status === "failed") out.push(choice<Act>({ op: "retry", at }));
      });
    }

    // ↑ holds a waiting follow-up in the composer; sending or clearing the draft lets it go.
    if (snap.mounted && snap.outbox.some((e) => e.held)) out.push(choice<Act>({ op: "unhold" }));
    else if (snap.mounted)
      snap.outbox.forEach((e, at) => {
        if (e.kind === "queued" && e.status === "waiting")
          out.push(choice<Act>({ op: "hold", at }));
      });

    for (const index of snap.landable) out.push(choice<Act>({ op: "land", index }, 2));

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
    const queued = snap.outbox.filter((e) => e.kind === "queued");
    const inFlight = queued.filter((e) => e.status === "sending" || e.status === "sent").length;
    const settled = snap.queued - queued.length;
    const waiting = queued.some((e) => e.status === "waiting" && !e.held);

    const onItsWay = snap.outbox.some(
      (e) => e.status !== "failed" && !(e.held && e.status === "waiting")
    );

    assert(inFlight <= 1, "one-follow-up-in-flight");

    assert(!onItsWay || snap.feedOpen, "feed-open-while-on-its-way");

    // With no view, a feed nothing needs (all settled, failed or held) is let go.
    assert(snap.mounted || onItsWay || !snap.feedOpen, "feed-closed-once-settled");

    // Every follow-up whose Turn started has left the outbox once it was answered, and no other has.
    if (snap.unanswered.length === 0) expect(settled, "settled-iff-started").toEqual(snap.started);

    // Shown or not, a waiting follow-up goes once the session takes a Turn.
    if (snap.idle && snap.unanswered.length === 0 && snap.startable.length === 0)
      assert(!waiting, "waiting-sent-when-idle");
  },
});
