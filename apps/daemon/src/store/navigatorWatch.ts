/** What the Navigator is owed, folded from graph and Lead Session events (ADR 0124). */
import {
  type ConstellationEvent,
  type DomainEvent,
  MessageTarget,
  type SessionId,
  type TurnId,
} from "@polaris/protocol";
import { Predicate } from "effect";
import {
  isLeadKickoffAction,
  isWatchNews,
  leadTurnContent,
} from "../constellation/delivery/watchContent.ts";

type WatchedEvent = Extract<ConstellationEvent, { _tag: "NavigatorWatched" }>;

export type WatchSteerPrefix = NonNullable<WatchedEvent["prefix"]>;

interface SteerIntent {
  readonly event: WatchedEvent;
  readonly prefix: WatchSteerPrefix;
  /** Exact folded ends, not a later Continue with the same Turn ID and timestamp. */
  readonly turns: ReadonlyMap<TurnId, PendingLeadTurn>;
}

type RecoveredSteer = Pick<WatchSteerPrefix, "questionKeys" | "signalRevisions"> & {
  readonly revision: number;
  readonly turns: ReadonlyMap<TurnId, PendingLeadTurn>;
};

export interface NavigatorWatch {
  readonly steer: SteerIntent | null;
  readonly recoveredSteer: RecoveredSteer | null;
  readonly refusedAfterSequence: number | null;
  /** Ended Lead Turns not covered yet, even after they leave the Session snapshot. */
  readonly pending: ReadonlyMap<TurnId, PendingLeadTurn>;
  /** Empty ends held apart from deliverable content until an exact reply receipt. */
  readonly lateReplies: ReadonlyMap<TurnId, LateReply>;
  /** Text the prose detector must still inspect even though the digest discarded its end. */
  readonly proseCandidates: ReadonlyMap<TurnId, string>;
  readonly kickoff: { readonly turnId: TurnId; readonly ownAction: boolean } | null;
  /** Exact Lead Turns that took a Navigator input, or their start times on older receipts. */
  readonly replyInputs: ReadonlySet<string>;
  /** Navigator inputs to the Lead whose receipt may still land after a Turn ends. */
  readonly inFlightInputs: ReadonlySet<string>;
  /** Latest reportable graph change and the latest prefix it was possible to deliver in. */
  readonly newsRevision: number;
  readonly coveredNewsRevision: number;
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
  readonly ceiling: boolean;
}

interface LateReply {
  readonly endedAt: string;
  readonly sessionId: SessionId;
  readonly inputs: ReadonlySet<string>;
}

const replyStartKey = (sessionId: SessionId, at: string) => JSON.stringify([sessionId, at]);

const replyTurnKey = (sessionId: SessionId, id: TurnId) => JSON.stringify([sessionId, "turn", id]);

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
export const foldEndedLeadTurn = (
  watch: NavigatorWatch,
  event: typeof DomainEvent.cases.TurnEnded.Type
): NavigatorWatch => {
  const { id, endedAt, sessionId, startedAt } = event.turn;

  if (endedAt === null || watch.watched.has(id) || watch.pending.has(id)) return watch;

  const reply =
    watch.replyInputs.has(replyTurnKey(sessionId, id)) ||
    watch.replyInputs.has(replyStartKey(sessionId, startedAt));

  const kickoff = watch.kickoff?.turnId === id ? watch.kickoff : null;

  const content = leadTurnContent(
    event,
    watch.newsRevision > watch.coveredNewsRevision,
    kickoff?.ownAction
  );

  const proseCandidates =
    event.replyWithoutPreview === true && !watch.filed.has(id)
      ? new Map(watch.proseCandidates).set(id, endedAt)
      : watch.proseCandidates;

  const next =
    kickoff === null && proseCandidates === watch.proseCandidates
      ? watch
      : { ...watch, kickoff: kickoff === null ? watch.kickoff : null, proseCandidates };

  if (content !== "empty" || reply)
    return {
      ...next,
      pending: new Map(next.pending).set(id, { endedAt, reply, ceiling: content === "ceiling" }),
    };

  if (next.inFlightInputs.size === 0) return next;

  return {
    ...next,
    lateReplies: new Map(next.lateReplies).set(id, {
      endedAt,
      sessionId,
      inputs: next.inFlightInputs,
    }),
  };
};

/** Continue reopens the same Turn ID: only its next end can join the digest. */
export const foldReopenedLeadTurn = (watch: NavigatorWatch, id: TurnId): NavigatorWatch => {
  if (
    !watch.pending.has(id) &&
    !watch.watched.has(id) &&
    !watch.lateReplies.has(id) &&
    !watch.proseCandidates.has(id)
  )
    return watch;
  const pending = new Map(watch.pending);
  const watched = new Set(watch.watched);
  pending.delete(id);
  watched.delete(id);

  const lateReplies = new Map(watch.lateReplies);
  const proseCandidates = new Map(watch.proseCandidates);
  lateReplies.delete(id);
  proseCandidates.delete(id);

  return { ...watch, pending, watched, lateReplies, proseCandidates };
};

export const userQuestionKey = (attemptId: string, questionId: string) =>
  JSON.stringify([attemptId, questionId]);

const coveredTurns = (watch: NavigatorWatch, intent: SteerIntent, recovered: boolean) => {
  const pending = new Map(watch.pending);
  const watched = new Set(watch.watched);
  const replies = new Map<TurnId, PendingLeadTurn>();

  for (const [turnId, ended] of intent.turns) {
    if (pending.get(turnId) !== ended) continue;

    if (recovered && ended.reply) replies.set(turnId, ended);
    else {
      pending.delete(turnId);
      watched.add(turnId);
    }
  }

  return { pending, watched, replies };
};

const coverSteer = (watch: NavigatorWatch, intent: SteerIntent): NavigatorWatch => {
  const { pending, watched } = coveredTurns(watch, intent, false);
  const { prefix } = intent;
  const asked = new Map(watch.asked);
  const signals = new Map(watch.signals);

  for (const key of prefix.questionKeys) asked.delete(key);

  for (const revision of prefix.signalRevisions) signals.delete(revision);

  return {
    ...watch,
    steer: null,
    pending,
    watched,
    asked,
    signals,
    revision: prefix.snapshotRevision,
    coveredNewsRevision: prefix.snapshotRevision,
  };
};

const recoverSteer = (watch: NavigatorWatch, intent: SteerIntent): NavigatorWatch => {
  const { pending, watched, replies } = coveredTurns(watch, intent, true);
  const { questionKeys, signalRevisions, snapshotRevision } = intent.prefix;
  const wake = replies.size > 0 || questionKeys.length > 0 || signalRevisions.length > 0;

  return {
    ...watch,
    steer: null,
    pending,
    watched,
    revision: wake ? watch.revision : snapshotRevision,
    coveredNewsRevision: snapshotRevision,
    recoveredSteer: wake
      ? { revision: intent.event.revision, turns: replies, questionKeys, signalRevisions }
      : null,
  };
};

const prepareSteer = (watch: NavigatorWatch, event: WatchedEvent): NavigatorWatch => {
  const { prefix } = event;

  if (watch.steer !== null || watch.final !== null || prefix === undefined) return watch;
  const turns = new Map<TurnId, PendingLeadTurn>();

  for (const { turnId, endedAt } of prefix.turnEnds) {
    const ended = watch.pending.get(turnId);

    if (ended?.endedAt === endedAt) turns.set(turnId, ended);
  }

  return {
    ...watch,
    steer: { event, prefix, turns },
    refusedAfterSequence: null,
    recoveredSteer: null,
  };
};

const foldSteer = (watch: NavigatorWatch, event: WatchedEvent): NavigatorWatch => {
  if (event.phase === "prepared") return prepareSteer(watch, event);
  const { steer } = watch;

  if (
    steer === null ||
    steer.event.revision !== event.preparedRevision ||
    steer.event.navigatorSessionId !== event.navigatorSessionId ||
    steer.event.turnId !== event.turnId
  )
    return watch;

  if (event.phase === "refused")
    return { ...watch, steer: null, refusedAfterSequence: event.refusedAfterSequence ?? null };

  return event.phase === "recovered" ? recoverSteer(watch, steer) : coverSteer(watch, steer);
};

const covered = (watch: NavigatorWatch, event: WatchedEvent): NavigatorWatch | null => {
  if (event.steered && (event.phase !== undefined || event.preparedRevision !== undefined))
    return foldSteer(watch, event);

  if (watch.final !== null) return event.steered ? watch : null;
  const seen = new Set(event.leadTurnIds);

  return {
    ...watch,
    pending: new Map([...watch.pending].filter(([id]) => !seen.has(id))),
    watched: new Set([...watch.watched, ...seen]),
    revision: event.revision,
    coveredNewsRevision: event.revision,
    signals: new Map(),
    asked: new Map(),
    recoveredSteer: null,
    refusedAfterSequence: null,
  };
};

type OperatorMessage = Extract<ConstellationEvent, { _tag: "OperatorMessageSent" }>;

const foldReplyInput = (
  watch: NavigatorWatch,
  { id, sessionId, at, turnId }: Extract<ConstellationEvent, { _tag: "WorkerInputDelivered" }>
): NavigatorWatch => {
  const key = turnId === undefined ? replyStartKey(sessionId, at) : replyTurnKey(sessionId, turnId);
  const inFlightInputs = new Set(watch.inFlightInputs);
  inFlightInputs.delete(id);
  const lateReplies = new Map(watch.lateReplies);
  const pending = new Map(watch.pending);
  const ended = turnId === undefined ? undefined : pending.get(turnId);

  if (ended !== undefined && turnId !== undefined && !ended.reply)
    pending.set(turnId, { ...ended, reply: true });

  for (const [candidateId, candidate] of lateReplies) {
    if (candidate.sessionId === sessionId && candidate.inputs.has(id) && candidateId === turnId) {
      pending.set(candidateId, { endedAt: candidate.endedAt, ceiling: false, reply: true });
      lateReplies.delete(candidateId);
    } else if (![...candidate.inputs].some((input) => inFlightInputs.has(input)))
      lateReplies.delete(candidateId);
  }

  return {
    ...watch,
    inFlightInputs,
    replyInputs: new Set([...watch.replyInputs, key]),
    pending,
    lateReplies,
  };
};

const foldFiledQuestion = (
  watch: NavigatorWatch,
  { notification: { item } }: Extract<ConstellationEvent, { _tag: "NotificationQueued" }>,
  at: string
): NavigatorWatch => {
  if (!Predicate.isTagged(item, "Question")) return watch;

  const proseCandidates = new Map(watch.proseCandidates);

  if (item.leadTurnId != null) proseCandidates.delete(item.leadTurnId);

  return {
    ...watch,
    proseCandidates,
    filed: item.leadTurnId == null ? watch.filed : new Set([...watch.filed, item.leadTurnId]),
    asked:
      item.routedTo === "navigator"
        ? new Map(watch.asked).set(userQuestionKey(item.attemptId, item.question.id), at)
        : watch.asked,
  };
};

const foldActiveWatch = (
  watch: NavigatorWatch,
  event: ConstellationEvent,
  at: string,
  lead: SessionId,
  sent: ReadonlyMap<string, OperatorMessage>
): NavigatorWatch => {
  if (Predicate.isTagged(event, "NotificationQueued")) return foldFiledQuestion(watch, event, at);

  if (
    Predicate.isTagged(event, "WorkerInputDelivered") &&
    event.sessionId === lead &&
    sent.get(event.id)?.by === "navigator"
  )
    return foldReplyInput(watch, event);

  if (Predicate.isTagged(event, "OperatorMessageSent") && event.detectedQuestion !== undefined) {
    const proseCandidates = new Map(watch.proseCandidates);
    proseCandidates.delete(event.detectedQuestion.turnId);

    return {
      ...watch,
      proseCandidates,
      detected: new Set([...watch.detected, detectedQuestionKey(event.detectedQuestion)]),
      signals: new Map(watch.signals).set(event.revision, {
        cause: "apparent user question",
        at,
        text: event.text,
        immediate: true,
      }),
    };
  }

  if (
    Predicate.isTagged(event, "OperatorMessageSent") &&
    event.by === "navigator" &&
    MessageTarget.guards.Lead(event.target)
  )
    return { ...watch, inFlightInputs: new Set([...watch.inFlightInputs, event.id]) };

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
      lateReplies: new Map(),
      proseCandidates: new Map(),
      kickoff:
        event.kickoffTurnId === undefined
          ? null
          : { turnId: event.kickoffTurnId, ownAction: false },
      replyInputs: new Set(),
      inFlightInputs: new Set(),
      newsRevision: event.revision,
      coveredNewsRevision: event.revision,
      steer: null,
      recoveredSteer: null,
      refusedAfterSequence: null,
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

  const latest = isWatchNews(event) ? { ...watch, newsRevision: event.revision } : watch;

  const kickoff = latest.kickoff;

  const next =
    kickoff !== null && !kickoff.ownAction && isLeadKickoffAction(event)
      ? { ...latest, kickoff: { ...kickoff, ownAction: true } }
      : latest;

  return foldActiveWatch(next, event, at, lead, sent);
};
