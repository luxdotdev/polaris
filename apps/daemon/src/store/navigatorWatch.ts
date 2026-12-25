/** What the Navigator is owed, folded from graph and Lead Session events (ADR 0124). */
import {
  type ApprovalRequest,
  type ConstellationEvent,
  type ConstellationId,
  type DomainEvent,
  MessageTarget,
  type RequestId,
  type SessionId,
  type TurnId,
} from "@polaris/protocol";
import { Predicate } from "effect";
import {
  isLeadKickoffAction,
  isWatchNews,
  leadTurnContent,
} from "../constellation/delivery/watchContent.ts";
import type { ConstellationRecord } from "./constellation.ts";
import type { ReadModel } from "./model.ts";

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
  readonly more: boolean;
  readonly recoveredSteer: RecoveredSteer | null;
  readonly refusedAfterSequence: number | null;
  /** Ended Lead Turns not covered yet, even after they leave the Session snapshot. */
  readonly pending: ReadonlyMap<TurnId, PendingLeadTurn>;
  /** Empty ends held apart from deliverable content until an exact reply receipt. */
  readonly lateReplies: ReadonlyMap<TurnId, LateReply>;
  /** Unchecked Lead Turn ends, including text absent from the routine digest. */
  readonly proseCandidates: ReadonlyMap<TurnId, LeadProseCandidate>;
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

interface LeadTurnEnd {
  readonly endedAt: string;
  readonly endSequence: number;
}

interface PendingLeadTurn extends LeadTurnEnd {
  readonly reply: boolean;
  readonly ceiling: boolean;
}

interface LeadProseCandidate extends LeadTurnEnd {
  readonly sessionId: SessionId;
  readonly previewless: boolean;
  readonly ifReadable: "ceiling" | "rider" | null;
}

interface LateReply extends LeadTurnEnd {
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
    | "apparent user question"
    | "Navigator re-ask";
  readonly at: string;
  readonly text?: string;
  /** The Lead Session that wrote `text`; absent on the Daemon's own words. */
  readonly from?: SessionId;
  /** The Harness question `text` relays: the signal lasts only while it is pending. */
  readonly requestId?: RequestId;
  /** That question was handed to the user while this signal was owed. */
  readonly forUser?: true;
  readonly immediate?: boolean;
}

const signalOf = (
  event: ConstellationEvent,
  at: string,
  lead: SessionId
): NavigatorSignal | null => {
  if (
    Predicate.isTagged(event, "LeadChanged") ||
    Predicate.isTagged(event, "LeadHandoverRequested")
  )
    return { cause: "handover", at };

  if (Predicate.isTagged(event, "LoopStopped")) return { cause: "Loop stopped", at };

  if (
    Predicate.isTagged(event, "OperatorMessageSent") &&
    MessageTarget.guards.Navigator(event.target)
  ) {
    if (event.navigatorReask === true)
      return { cause: "Navigator re-ask", at, text: event.text, immediate: true };

    if (event.by === "lead") {
      const signal = { cause: "Lead message", at, text: event.text, from: lead } as const;

      return event.harnessRequestId === undefined
        ? signal
        : { ...signal, requestId: event.harnessRequestId, immediate: true };
    }
  }

  return Predicate.isTagged(event, "QuestionEscalated") ||
    Predicate.isTagged(event, "ClaimHandedUp") ||
    Predicate.isTagged(event, "LoopHandedUp")
    ? { cause: "escalation", at }
    : null;
};

const trackProse = (
  watch: NavigatorWatch,
  { turn, replyWithoutPreview, replyPreviewKnown }: typeof DomainEvent.cases.TurnEnded.Type,
  end: LeadTurnEnd,
  ifReadable: LeadProseCandidate["ifReadable"]
) => {
  const turnId = turn.id;
  const previewless = replyWithoutPreview === true;

  if (
    watch.filed.has(turnId) ||
    watch.detected.has(detectedQuestionKey({ turnId, endedAt: end.endedAt })) ||
    (!previewless && turn.replyPreview == null && replyPreviewKnown === true)
  )
    return watch.proseCandidates;

  return new Map(watch.proseCandidates).set(turnId, {
    ...end,
    sessionId: turn.sessionId,
    previewless,
    ifReadable,
  });
};

/** A Turn end is a Session fact, not a Constellation revision. */
export const foldEndedLeadTurn = (
  watch: NavigatorWatch,
  event: typeof DomainEvent.cases.TurnEnded.Type,
  endSequence: number
): NavigatorWatch => {
  const { id, endedAt, sessionId, startedAt } = event.turn;

  if (endedAt === null || watch.watched.has(id) || watch.pending.has(id)) return watch;

  const reply =
    watch.replyInputs.has(replyTurnKey(sessionId, id)) ||
    watch.replyInputs.has(replyStartKey(sessionId, startedAt));

  const kickoff = watch.kickoff?.turnId === id ? watch.kickoff : null;

  const { routine, ifReadable } = leadTurnContent(
    event,
    watch.newsRevision > watch.coveredNewsRevision,
    kickoff?.ownAction
  );

  const end = { endedAt, endSequence };
  const proseCandidates = trackProse(watch, event, end, ifReadable);

  const next =
    kickoff === null && proseCandidates === watch.proseCandidates
      ? watch
      : { ...watch, kickoff: kickoff === null ? watch.kickoff : null, proseCandidates };

  if (routine !== "empty" || reply)
    return {
      ...next,
      pending: new Map(next.pending).set(id, { ...end, reply, ceiling: routine === "ceiling" }),
    };

  if (next.inFlightInputs.size === 0) return next;

  return {
    ...next,
    lateReplies: new Map(next.lateReplies).set(id, {
      ...end,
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

type PendingRequest = Pick<ApprovalRequest, "forUser"> | undefined;

/** Drops the signals of settled Harness questions, and marks those handed to the user. */
const withPendingQuestions = (
  watch: NavigatorWatch,
  pendingOf: (sessionId: SessionId | undefined, requestId: RequestId) => PendingRequest
): NavigatorWatch => {
  let changed = false;
  const signals = new Map<number, NavigatorSignal>();

  for (const [revision, signal] of watch.signals) {
    const { from, requestId } = signal;
    const pending = requestId === undefined ? undefined : pendingOf(from, requestId);

    if (requestId !== undefined && pending === undefined) {
      changed = true;
    } else if (pending?.forUser === true && signal.forUser !== true) {
      changed = true;
      signals.set(revision, { ...signal, forUser: true });
    } else signals.set(revision, signal);
  }

  return changed ? { ...watch, signals } : watch;
};

/** What a Navigator is owed of a Lead's Harness question follows the request itself (ADR 0124). */
export const foldHarnessQuestions = (model: ReadModel): ReadModel => {
  let constellations: Map<ConstellationId, ConstellationRecord> | undefined;

  for (const [id, record] of model.constellations) {
    if (record.watch === null) continue;

    const watch = withPendingQuestions(record.watch, (from, requestId) =>
      from === undefined ? undefined : model.sessions.get(from)?.pending.get(requestId)
    );

    if (watch !== record.watch)
      (constellations ??= new Map(model.constellations)).set(id, { ...record, watch });
  }

  return constellations === undefined ? model : { ...model, constellations };
};

export const userQuestionKey = (attemptId: string, questionId: string) =>
  JSON.stringify([attemptId, questionId]);

const dropCoveredProse = (watch: NavigatorWatch, pending: ReadonlyMap<TurnId, PendingLeadTurn>) => {
  const keep = ([id, end]: [TurnId, LeadProseCandidate]) => end.previewless || pending.has(id);

  return new Map([...watch.proseCandidates].filter(keep));
};

/** The same Turn end, though a late input receipt may since have made it a reply. */
export const sameLeadEnd = (end: LeadTurnEnd, other: LeadTurnEnd | undefined) =>
  end.endSequence === other?.endSequence;

const coveredTurns = (watch: NavigatorWatch, intent: SteerIntent, recovered: boolean) => {
  const pending = new Map(watch.pending);
  const watched = new Set(watch.watched);
  const replies = new Map<TurnId, PendingLeadTurn>();

  for (const [turnId, captured] of intent.turns) {
    const ended = pending.get(turnId);

    if (ended === undefined || !sameLeadEnd(captured, ended)) continue;

    if (recovered && ended.reply) replies.set(turnId, ended);
    // An accepted steer did not present this end as a reply, so it stays owed as one.
    else if (ended.reply === captured.reply) {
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
    proseCandidates: dropCoveredProse(watch, pending),
    watched,
    asked,
    signals,
    revision: prefix.snapshotRevision,
    coveredNewsRevision: prefix.snapshotRevision,
    more: intent.event.more === true,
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
    proseCandidates: dropCoveredProse(watch, pending),
    watched,
    revision: wake ? watch.revision : snapshotRevision,
    coveredNewsRevision: snapshotRevision,
    more: intent.event.more === true,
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

  if (watch.final !== null && event.steered) return watch;

  if (watch.final !== null && event.more !== true) return null;
  const seen = new Set(event.leadTurnIds);
  const pending = new Map([...watch.pending].filter(([id]) => !seen.has(id)));

  const prefix = event.prefix;
  const signals = new Map(watch.signals);
  const asked = event.more === true ? new Map(watch.asked) : new Map<string, string>();

  for (const rev of prefix?.signalRevisions ?? signals.keys()) signals.delete(rev);

  for (const key of prefix?.questionKeys ?? asked.keys()) asked.delete(key);

  return {
    ...watch,
    pending,
    proseCandidates: dropCoveredProse(watch, pending),
    watched: new Set([...watch.watched, ...seen]),
    revision: event.revision,
    coveredNewsRevision: event.revision,
    signals,
    asked,
    more: event.more === true,
    recoveredSteer: event.more === true ? watch.recoveredSteer : null,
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
      pending.set(candidateId, {
        endedAt: candidate.endedAt,
        endSequence: candidate.endSequence,
        ceiling: false,
        reply: true,
      });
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

const foldProseChecks = (
  watch: NavigatorWatch,
  event: Extract<ConstellationEvent, { _tag: "LeadProseChecked" }>
): NavigatorWatch => {
  const proseCandidates = new Map(watch.proseCandidates);
  const promoted = new Map<TurnId, PendingLeadTurn>();

  for (const { turnId, endedAt, readableWithoutPreview } of event.ends) {
    const candidate = proseCandidates.get(turnId);

    if (candidate?.endedAt !== endedAt) continue;
    proseCandidates.delete(turnId);

    if (
      readableWithoutPreview &&
      candidate.ifReadable !== null &&
      !watch.pending.has(turnId) &&
      !watch.watched.has(turnId)
    )
      promoted.set(turnId, {
        endedAt,
        endSequence: candidate.endSequence,
        reply: false,
        ceiling: candidate.ifReadable === "ceiling",
      });
  }

  if (promoted.size === 0) return { ...watch, proseCandidates };

  const pending = new Map([...watch.pending, ...promoted]);

  const lateReplies = new Map(watch.lateReplies);

  for (const id of promoted.keys()) lateReplies.delete(id);

  return { ...watch, proseCandidates, pending, lateReplies };
};

const foldActiveWatch = (
  watch: NavigatorWatch,
  event: ConstellationEvent,
  at: string,
  lead: SessionId,
  sent: ReadonlyMap<string, OperatorMessage>
): NavigatorWatch => {
  if (Predicate.isTagged(event, "NotificationQueued")) return foldFiledQuestion(watch, event, at);

  if (Predicate.isTagged(event, "LeadProseChecked")) return foldProseChecks(watch, event);

  if (
    Predicate.isTagged(event, "WorkerInputDelivered") &&
    event.sessionId === lead &&
    sent.get(event.id)?.by === "navigator"
  )
    return foldReplyInput(watch, event);

  if (Predicate.isTagged(event, "OperatorMessageSent") && event.detectedQuestion !== undefined) {
    const proseCandidates = new Map(watch.proseCandidates);
    // A handover since that Turn ended leaves its text the former Lead's.
    const from = proseCandidates.get(event.detectedQuestion.turnId)?.sessionId ?? lead;
    proseCandidates.delete(event.detectedQuestion.turnId);

    return {
      ...watch,
      proseCandidates,
      detected: new Set([...watch.detected, detectedQuestionKey(event.detectedQuestion)]),
      signals: new Map(watch.signals).set(event.revision, {
        cause: "apparent user question",
        at,
        text: event.text,
        from,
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

  const signal = signalOf(event, at, lead);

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
      more: false,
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
      ? { ...watch, proseCandidates: new Map(), final: { sessionId: event.sessionId, at } }
      : null;

  const latest = isWatchNews(event) ? { ...watch, newsRevision: event.revision } : watch;

  const kickoff = latest.kickoff;

  const next =
    kickoff !== null && !kickoff.ownAction && isLeadKickoffAction(event)
      ? { ...latest, kickoff: { ...kickoff, ownAction: true } }
      : latest;

  return foldActiveWatch(next, event, at, lead, sent);
};
