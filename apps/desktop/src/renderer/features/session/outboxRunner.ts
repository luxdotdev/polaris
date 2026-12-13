/**
 * A session's outbox run outside its view: it settles entries as the feed changes and sends the
 * next queued follow-up once the session takes a Turn, shown or not. It holds the session's feed
 * open while anything is on its way, and lets go once no view holds it and nothing is.
 */
import type { SessionId } from "@polaris/protocol";
import { type Connection, sessionKey } from "../../store/store.ts";
import type { SessionModel } from "../../store/sessionModel.ts";
import { composerMode, openQuestion } from "./model/intent.ts";
import { nextQueued, nextTurnIndex, type Outgoing, settleOutbox } from "./model/outbox.ts";
import { deliver, type Outbound } from "./outboxDeliver.ts";
import { patchOutgoing, patchSessionUi, readSessionUi } from "./state.ts";

export type OutboxConnection = Pick<Connection, "store" | "openSession">;

interface Runner {
  views: number;
  readonly run: () => void;
  readonly stop: () => void;
}

const runners = new Map<string, Runner>();

/** The session takes a new Turn now: the composer's `send` mode, from the feed's model. */
const takesTurn = (model: SessionModel, sessionId: SessionId) =>
  model.session !== null &&
  composerMode({
    state: model.session.state,
    lastTurn: model.turns.at(-1)?.turn.status ?? null,
    pendingApprovals: model.pendingApprovals.length,
    question: openQuestion(model.pendingApprovals, sessionId),
    canSteer: false,
  }).kind === "send";

/**
 * Something the feed still has to show: a follow-up not yet started, or a steer not yet landed.
 * Never the follow-up held in the composer (`held`), which doesn't send.
 */
const onItsWay = (entry: Outgoing, held: string | null) =>
  entry.status !== "failed" && !(entry.status === "waiting" && entry.id === held);

const heldId = (uiKey: string) => {
  const { recall } = readSessionUi(uiKey);

  return recall?.kind === "outbox" ? recall.id : null;
};

const anyOnItsWay = (uiKey: string) => {
  const held = heldId(uiKey);

  return readSessionUi(uiKey).outbox.some((entry) => onItsWay(entry, held));
};

const step = (
  connection: OutboxConnection,
  hostKey: string,
  uiKey: string,
  sessionId: SessionId,
  again: () => void
) => {
  const model = connection.store.getState().sessions[sessionKey(hostKey, sessionId)];

  if (model === undefined) return;
  const { outbox } = readSessionUi(uiKey);
  const settled = settleOutbox(outbox, model.turns);

  if (settled !== outbox) patchSessionUi(uiKey, () => ({ outbox: settled }));

  const next = takesTurn(model, sessionId) ? nextQueued(settled, heldId(uiKey)) : null;

  if (next === null) return;

  const sending = {
    ...next,
    status: "sending" as const,
    baseline: nextTurnIndex(model.turns),
    error: null,
  };

  patchOutgoing(uiKey, next.id, () => sending);
  deliver(hostKey, uiKey, sending, sessionId, again);
};

const start = (
  connection: OutboxConnection,
  hostKey: string,
  uiKey: string,
  sessionId: SessionId
) => {
  const closeFeed = connection.openSession(hostKey, sessionId);
  let running = false;

  const runner: Runner = {
    views: 0,
    run: () => {
      // A step's own writes don't step again; the next feed change or kick does.
      if (running) return;
      running = true;

      try {
        step(connection, hostKey, uiKey, sessionId, () => runners.get(uiKey)?.run());
      } finally {
        running = false;
      }

      if (runner.views === 0 && !anyOnItsWay(uiKey)) runner.stop();
    },
    stop: () => {
      unsubscribe();
      closeFeed();
      runners.delete(uiKey);
    },
  };

  const unsubscribe = connection.store.subscribe((next, prev) => {
    const key = sessionKey(hostKey, sessionId);

    if (next.sessions[key] !== prev.sessions[key]) runner.run();
  });

  runners.set(uiKey, runner);

  return runner;
};

const runnerFor = (
  connection: OutboxConnection,
  hostKey: string,
  uiKey: string,
  sessionId: SessionId
) => runners.get(uiKey) ?? start(connection, hostKey, uiKey, sessionId);

/** A view shows the session: the runner stays until it lets go, then as long as anything is on its way. */
export const holdOutbox = (
  connection: OutboxConnection,
  hostKey: string,
  uiKey: string,
  sessionId: SessionId
) => {
  const runner = runnerFor(connection, hostKey, uiKey, sessionId);

  runner.views++;
  runner.run();

  return () => {
    runner.views--;
    runner.run();
  };
};

/** The outbox changed outside a feed change (queued, retried, released from the composer): step now. */
export const kickOutbox = (
  connection: OutboxConnection,
  hostKey: string,
  uiKey: string,
  sessionId: SessionId
) => runnerFor(connection, hostKey, uiKey, sessionId).run();

/**
 * Sends a steer, new or retried in place (same `id`): its answer steps the runner, so a steer
 * refused or ended after the view went still settles and lets the feed go.
 */
export const sendSteer = (
  connection: OutboxConnection,
  hostKey: string,
  uiKey: string,
  sessionId: SessionId,
  entry: Outbound
) => {
  runnerFor(connection, hostKey, uiKey, sessionId);
  patchSessionUi(uiKey, (ui) => ({
    outbox: ui.outbox.some((e) => e.id === entry.id)
      ? ui.outbox.map((e) => (e.id === entry.id ? entry : e))
      : [...ui.outbox, entry],
  }));
  deliver(hostKey, uiKey, entry, sessionId, () => runners.get(uiKey)?.run());
};

/** Stops every runner and lets its feed go: a test's teardown. */
export const stopOutboxRunners = () => {
  for (const runner of runners.values()) runner.stop();
};
