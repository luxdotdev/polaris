import {
  NotificationItem,
  type ConstellationId,
  type DomainEvent,
  type HostId,
  type TurnId,
} from "@polaris/protocol";
import { Clock, Effect, Predicate } from "effect";
import { withWorkerAdmission } from "../../resources/workerAdmission.ts";
import { decideSession } from "../../engine/session.ts";
import { serialInput, startupReceipted } from "./boundary.ts";
import { EventStore } from "../../store/EventStore.ts";
import { GraphDecision } from "../decision.ts";
import { deliverWorkerBatch } from "./workerBatch.ts";
import { decideConstellationJournal, type ConstellationJournalInput } from "../journal.ts";
import { ConstellationOwner } from "../runtime.ts";
import { ConstellationSessionEffects } from "./inputs.ts";
import { journalContext } from "./journal.ts";
import type { ConstellationRecord } from "../../store/constellation.ts";
import type { ReadModel } from "../../store/model.ts";
import { pauseHoldsInput, pendingInputs, type PendingInput } from "./messages.ts";
import { localInputText, withholdTransfer } from "./privateResults.ts";
import { newTurn, startedTurn, takesDelivery, waitForBoundary } from "./turns.ts";
import { unblocksAttempt } from "../blocked.ts";
import { heldWait } from "../waiting.ts";
import { sessionRestartNote } from "../restartNote.ts";
import { ConstellationTimestamp } from "./time.ts";

/**
 * `steer` delivers only into a live Turn, `send` only as a new Turn, `any` either way. `busy`: the
 * Harness refused the steer, or a Turn is in flight for `send`; the input stays queued.
 */
type DeliveryMode = "steer" | "send" | "any";

type DeliveryResult = "delivered" | "busy" | "skipped";

/** The graph, Session and any blocked Attempt `input` would go to now, or null to leave it queued. */
const deliveryTarget = (
  model: ReadModel,
  id: ConstellationId,
  input: PendingInput,
  owner: HostId
) => {
  const graph = model.constellations.get(id);
  const record = model.sessions.get(input.sessionId);

  if (
    graph === undefined ||
    record === undefined ||
    graph.graph.hostId !== owner ||
    graph.graph.state === "archived" ||
    !pendingInputs(graph).some((i) => i.id === input.id && i.sessionId === input.sessionId) ||
    pauseHoldsInput(graph, input) ||
    (graph.graph.leadSessionId === input.sessionId && graph.handoverRequest !== null)
  )
    return null;

  const blocked = graph.graph.attempts.findLast(
    (a) => a.sessionId === input.sessionId && a.state === "blocked"
  );

  if (
    blocked !== undefined &&
    (record.turns.some((t) => t.status === "working") || !unblocksAttempt(graph, blocked, input.id))
  )
    return null;

  return { graph, record, blocked };
};

/** Only an input that reaches the Harness has a span: most tries find it busy (ENG-1333). */
const traced = Effect.withSpan("Constellation.deliverLocalInput");

const deliverInput = Effect.fnUntraced(function* (
  id: ConstellationId,
  input: PendingInput,
  mode: DeliveryMode
) {
  const store = yield* EventStore;
  const effects = yield* ConstellationSessionEffects;
  const owner = yield* ConstellationOwner;
  const canSteer = yield* effects.canSteer(input.sessionId);
  let steerText: string | undefined;
  let steeredInto: TurnId | undefined;
  let busy = false;

  const result = yield* store.commit({
    commandId: null,
    decide: (model, protect = withholdTransfer) =>
      Effect.gen(function* () {
        const target = deliveryTarget(model, id, input, owner);

        if (target === null) return [];
        const { graph, record, blocked } = target;
        const working = record.turns.find((t) => t.status === "working");

        if (
          working !== undefined &&
          (mode === "send" || !canSteer || input.boundary !== undefined)
        ) {
          busy = true;

          return [];
        }

        if (mode === "steer") {
          const attempt = graph.graph.attempts.findLast((a) => a.sessionId === input.sessionId);

          if (
            working === undefined ||
            !canSteer ||
            (attempt !== undefined && !(yield* startupReceipted(store, attempt.id)))
          )
            return [];
        }

        if (working === undefined && input.worker)
          return yield* deliverWorkerBatch(graph, record, blocked, input, protect);

        const turn = newTurn(record.session, "", new Date().toISOString());

        if (working === undefined && !takesDelivery(record, turn)) return [];

        if (working !== undefined) {
          const session = decideSession(record, {
            type: "turn.steer",
            canSteer,
            takesAttachments: true,
          });

          if (session.rejection !== null) return [];
          // A steer is marked delivered only once the Harness takes it (ENG-1156).
          steerText = yield* localInputText(graph, input, protect);
          steeredInto = working.id;

          return [];
        }

        const prompt = yield* localInputText(graph, input, protect);
        const queued = newTurn(record.session, prompt, turn.startedAt, turn.id);
        const session = decideSession(record, { type: "turn.send", turn: queued });

        return session.rejection === null
          ? yield* delivered(graph, input, session.events, turn.startedAt)
          : [];
      }),
  });

  if (busy) return "busy" satisfies DeliveryResult;

  if (steerText !== undefined) {
    const steered = effects.steer(input.sessionId, steerText, steeredInto).pipe(
      Effect.tap((taken) => (taken ? markSteered(id, input, steeredInto) : Effect.void)),
      traced
    );

    return (yield* steered) ? "delivered" : "busy";
  }

  if (!Predicate.isTagged(result, "Committed") || result.envelopes.length === 0) return "skipped";
  const turn = startedTurn(result.envelopes.map((e) => e.event));

  if (turn !== undefined) yield* effects.runTurn(turn, turn.prompt, "new-turn").pipe(traced);

  return "delivered";
});

const leadInputTurn = (graph: ConstellationRecord, input: PendingInput, turnId?: TurnId) =>
  graph.graph.leadSessionId === input.sessionId ? turnId : undefined;

const delivered = (
  graph: ConstellationRecord,
  input: PendingInput,
  turnEvents: ReadonlyArray<DomainEvent>,
  at: string,
  steeredInto?: TurnId
) => {
  const turnId = steeredInto ?? leadInputTurn(graph, input, startedTurn(turnEvents)?.id);

  const receipt = {
    type: "inputDelivered",
    id: input.id,
    sessionId: input.sessionId,
    turnEvents,
  } satisfies ConstellationJournalInput;

  const decision = decideConstellationJournal(
    graph,
    turnId === undefined ? receipt : { ...receipt, turnId },
    journalContext(graph, at)
  );

  return decision.rejection === null
    ? Effect.succeed(decision.events)
    : Effect.fail(decision.rejection);
};

/** Records a steer the Harness took; an input no longer pending was already marked. */
const markSteered = Effect.fnUntraced(function* (
  id: ConstellationId,
  input: PendingInput,
  turnId?: TurnId
) {
  const store = yield* EventStore;
  const now = yield* ConstellationTimestamp;

  yield* store.commit({
    commandId: null,
    decide: (model) => {
      const graph = model.constellations.get(id);

      return graph === undefined ? Effect.succeed([]) : delivered(graph, input, [], now(), turnId);
    },
  });
});

const nudge = Effect.fn("Constellation.nudgeSilentWorker")(function* (
  id: ConstellationId,
  sessionId: PendingInput["sessionId"],
  endedTurnId: TurnId
) {
  const store = yield* EventStore;
  const effects = yield* ConstellationSessionEffects;
  const owner = yield* ConstellationOwner;
  const now = yield* Clock.currentTimeMillis;
  const timestamp = yield* ConstellationTimestamp;
  const note = yield* sessionRestartNote(store, sessionId);

  const result = yield* store.commit({
    commandId: null,
    decide: (model) => {
      const graph = model.constellations.get(id);
      const record = model.sessions.get(sessionId);

      const attempt = graph?.graph.attempts.findLast(
        (a) => a.sessionId === sessionId && a.state === "working"
      );

      if (
        graph === undefined ||
        graph.graph.hostId !== owner ||
        record === undefined ||
        record.turns.at(-1)?.id !== endedTurnId ||
        attempt === undefined ||
        (record.turns.at(-1)?.startedAt ?? "") < attempt.startedAt ||
        graph.graph.leadSessionId === sessionId ||
        graph.stale.has(attempt.id) ||
        [...graph.questions.values()].some(
          (q) => q.attemptId === attempt.id && q.answer === null && q.question.blocking
        ) ||
        graph.graph.state !== "running" ||
        // A queued input for the Session takes the Turn the nudge would.
        pendingInputs(graph).some((i) => i.sessionId === sessionId) ||
        // Waiting on Background Work: its Harness wakes it, or its wait runs out first.
        heldWait(graph, attempt, record, now) !== null
      )
        return Effect.succeed([]);

      if (attempt.nudgedAt !== null) {
        const stopped = [...graph.notifications.values()].some(
          (n) =>
            Predicate.isTagged(n.item, "Stopped") &&
            n.item.attemptId === attempt.id &&
            n.queuedAt >= (record.turns.at(-1)?.startedAt ?? "")
        );

        if (stopped) return Effect.succeed([]);
        const d = new GraphDecision(graph, journalContext(graph, timestamp()));
        d.notify(
          NotificationItem.cases.Stopped.make({ taskId: attempt.taskId, attemptId: attempt.id })
        );

        return Effect.succeed(d.events);
      }

      const ask = `Your Attempt isn't claimed: claim it, ask for a decision or answer, call block with the Tasks and reason you are waiting on, or call waiting_on if background work you started will wake you. Continue ${attempt.taskId} if work remains.`;
      const prompt = note === null ? ask : `${note}\n\n${ask}`;
      const turn = newTurn(record.session, prompt, timestamp());

      if (!takesDelivery(record, turn)) return Effect.succeed([]);

      const decision = decideConstellationJournal(
        graph,
        {
          type: "nudged",
          attemptId: attempt.id,
          turnId: turn.id,
          turnEvents: decideSession(record, { type: "turn.send", turn }).events,
        },
        journalContext(graph, turn.startedAt)
      );

      return decision.rejection === null
        ? Effect.succeed(decision.events)
        : Effect.fail(decision.rejection);
    },
  });

  if (Predicate.isTagged(result, "Committed")) {
    const turn = startedTurn(result.envelopes.map((e) => e.event));

    if (turn !== undefined) yield* effects.runTurn(turn, turn.prompt, "new-turn");
  }
});

export const deliverLocalInput = (
  id: ConstellationId,
  input: PendingInput,
  waitForTurn = true,
  onHeld?: (turnId: TurnId) => Effect.Effect<void>
) =>
  Effect.gen(function* () {
    const store = yield* EventStore;
    const effects = yield* ConstellationSessionEffects;
    const canSteer = yield* effects.canSteer(input.sessionId);
    const model = yield* store.model;
    const graph = model.constellations.get(id)?.graph;
    const attempt = graph?.attempts.findLast((a) => a.sessionId === input.sessionId);
    const record = model.sessions.get(input.sessionId);
    const working = record?.turns.find((t) => t.status === "working");
    // Skip the old Turn's receipt/commit round trip so pre-brief inputs retain FIFO.

    const afterStartup =
      attempt === undefined ||
      record?.turns.some((t) => t.id === `${attempt.id}:start`) === true ||
      (working !== undefined && working.startedAt > attempt.startedAt);

    let mode: DeliveryMode = input.boundary !== undefined ? "send" : "any";

    if (mode !== "send" && canSteer && working !== undefined && afterStartup) {
      const steered = yield* deliverInput(id, input, "steer");

      if (steered === "delivered") return;

      if (steered === "busy") mode = "send";
    }

    yield* sendAtBoundary(id, input, mode, waitForTurn, onHeld);
  });

/** A refused steer waits outside admission and the Session input gate (ENG-1156). */
const sendAtBoundary = Effect.fnUntraced(function* (
  id: ConstellationId,
  input: PendingInput,
  mode: DeliveryMode,
  waitForTurn: boolean,
  onHeld?: (turnId: TurnId) => Effect.Effect<void>
) {
  const store = yield* EventStore;
  let next = mode;

  while (true) {
    if (next === "send" && waitForTurn) yield* waitForBoundary(input.sessionId, onHeld);

    const result = yield* withWorkerAdmission(
      store,
      input.sessionId,
      serialInput(input.sessionId, deliverInput(id, input, next))
    );

    if (result === undefined)
      return yield* Effect.logError(
        "Local Constellation input remains queued: worker admission closed",
        { sessionId: input.sessionId, inputId: input.id }
      );

    if (result !== "busy" || !waitForTurn) return;
    next = "send";
  }
});

export const nudgeSilentWorker = (
  id: ConstellationId,
  sessionId: PendingInput["sessionId"],
  endedTurnId: TurnId
) =>
  Effect.gen(function* () {
    const store = yield* EventStore;
    yield* withWorkerAdmission(
      store,
      sessionId,
      serialInput(sessionId, nudge(id, sessionId, endedTurnId))
    );
  });
