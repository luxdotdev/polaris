/** What the Navigator is owed, folded from graph and Lead Session events (ADR 0124). */
import type { ConstellationEvent, SessionId, Turn, TurnId } from "@polaris/protocol";
import { Predicate } from "effect";

export interface NavigatorWatch {
  /** Ended Lead Turns not covered yet, even after they leave the Session snapshot. */
  readonly pending: ReadonlyMap<TurnId, PendingLeadTurn>;
  /** Delivery time of a Navigator message that started a Lead Turn (`replyKey`). */
  readonly replyInputs: ReadonlySet<string>;
  /** Typed user questions filed by the Lead, and Lead ends checked as apparent questions. */
  readonly filed: ReadonlySet<TurnId>;
  readonly detected: ReadonlySet<string>;
  /** Lead Turns a Watch Turn already covered. */
  readonly watched: ReadonlySet<TurnId>;
  /** The graph revision the Navigator last saw: its attach, then each watch. */
  readonly revision: number;
  /** Questions routed to the Navigator since the last watch, by key and queue time. */
  readonly asked: ReadonlyMap<string, string>;
  /** Non-question signals since the last watch, by graph revision. */
  readonly signals: ReadonlyMap<number, NavigatorSignal>;
  /** A released Navigator still owed its final watch, without any graph authority. */
  readonly final: { readonly sessionId: SessionId; readonly at: string } | null;
}

interface PendingLeadTurn {
  readonly endedAt: string;
  readonly reply: boolean;
}

const replyKey = (sessionId: SessionId, at: string) => JSON.stringify([sessionId, at]);

export const detectedQuestionKey = (turn: { readonly turnId: TurnId; readonly endedAt: string }) =>
  JSON.stringify([turn.turnId, turn.endedAt]);

export interface NavigatorSignal {
  readonly cause:
    | "escalation"
    | "handover"
    | "Lead message"
    | "Loop stopped"
    | "apparent user question";
  readonly at: string;
  readonly text?: string;
  readonly immediate?: boolean;
}

const signalOf = (event: ConstellationEvent, at: string): NavigatorSignal | null => {
  if (
    Predicate.isTagged(event, "LeadChanged") ||
    Predicate.isTagged(event, "LeadHandoverRequested")
  )
    return { cause: "handover", at };

  if (Predicate.isTagged(event, "LoopStopped")) return { cause: "Loop stopped", at };

  if (
    Predicate.isTagged(event, "OperatorMessageSent") &&
    event.by === "lead" &&
    Predicate.isTagged(event.target, "Navigator")
  )
    return { cause: "Lead message", at, text: event.text };

  return Predicate.isTagged(event, "QuestionEscalated") ||
    Predicate.isTagged(event, "ClaimHandedUp") ||
    Predicate.isTagged(event, "LoopHandedUp")
    ? { cause: "escalation", at }
    : null;
};

/** A Turn end is a Session fact, not a Constellation revision. */
export const foldEndedLeadTurn = (watch: NavigatorWatch, turn: Turn): NavigatorWatch => {
  const { id, endedAt } = turn;

  if (endedAt === null || watch.watched.has(id) || watch.pending.has(id)) return watch;

  const reply = watch.replyInputs.has(replyKey(turn.sessionId, turn.startedAt));

  return { ...watch, pending: new Map(watch.pending).set(id, { endedAt, reply }) };
};

/** Continue reopens the same Turn ID: only its next end can join the digest. */
export const foldReopenedLeadTurn = (watch: NavigatorWatch, id: TurnId): NavigatorWatch => {
  if (!watch.pending.has(id) && !watch.watched.has(id)) return watch;
  const pending = new Map(watch.pending);
  const watched = new Set(watch.watched);
  pending.delete(id);
  watched.delete(id);

  return { ...watch, pending, watched };
};

export const userQuestionKey = (attemptId: string, questionId: string) =>
  JSON.stringify([attemptId, questionId]);

const covered = (
  watch: NavigatorWatch,
  event: Extract<ConstellationEvent, { _tag: "NavigatorWatched" }>
): NavigatorWatch | null => {
  if (watch.final !== null) return null;
  const seen = new Set(event.leadTurnIds);

  return {
    ...watch,
    pending: new Map([...watch.pending].filter(([id]) => !seen.has(id))),
    watched: new Set([...watch.watched, ...seen]),
    revision: event.revision,
    signals: new Map(),
    asked: new Map(),
  };
};

type OperatorMessage = Extract<ConstellationEvent, { _tag: "OperatorMessageSent" }>;

const foldActiveWatch = (
  watch: NavigatorWatch,
  event: ConstellationEvent,
  at: string,
  lead: SessionId,
  sent: ReadonlyMap<string, OperatorMessage>
): NavigatorWatch => {
  if (Predicate.isTagged(event, "NotificationQueued")) {
    const { item } = event.notification;

    if (!Predicate.isTagged(item, "Question")) return watch;

    return {
      ...watch,
      filed: item.leadTurnId == null ? watch.filed : new Set([...watch.filed, item.leadTurnId]),
      asked:
        item.routedTo === "navigator"
          ? new Map(watch.asked).set(userQuestionKey(item.attemptId, item.question.id), at)
          : watch.asked,
    };
  }

  if (
    Predicate.isTagged(event, "WorkerInputDelivered") &&
    event.sessionId === lead &&
    sent.get(event.id)?.by === "navigator"
  )
    return {
      ...watch,
      replyInputs: new Set([...watch.replyInputs, replyKey(event.sessionId, event.at)]),
    };

  if (Predicate.isTagged(event, "OperatorMessageSent") && event.detectedQuestion !== undefined)
    return {
      ...watch,
      detected: new Set([...watch.detected, detectedQuestionKey(event.detectedQuestion)]),
      signals: new Map(watch.signals).set(event.revision, {
        cause: "apparent user question",
        at,
        text: event.text,
        immediate: true,
      }),
    };

  const signal = signalOf(event, at);

  return signal === null
    ? watch
    : { ...watch, signals: new Map(watch.signals).set(event.revision, signal) };
};

export const foldNavigatorWatch = (
  watch: NavigatorWatch | null,
  event: ConstellationEvent,
  at: string,
  lead: SessionId,
  sent: ReadonlyMap<string, OperatorMessage>
): NavigatorWatch | null => {
  if (Predicate.isTagged(event, "NavigatorAttached"))
    return {
      pending: new Map(),
      replyInputs: new Set(),
      filed: new Set(),
      detected: new Set(),
      watched: new Set(),
      revision: event.revision,
      signals: new Map(),
      asked: new Map(),
      final: null,
    };

  if (watch === null) return null;

  if (Predicate.isTagged(event, "NavigatorWatched")) return covered(watch, event);

  if (watch.final !== null) return watch;

  if (Predicate.isTagged(event, "NavigatorReleased"))
    return event.finalWatch === true
      ? { ...watch, final: { sessionId: event.sessionId, at } }
      : null;

  return foldActiveWatch(watch, event, at, lead, sent);
};
