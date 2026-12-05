/** What the Navigator has been shown of its Lead, folded from the graph's own events (ADR 0122). */
import type { ConstellationEvent, SessionId, TurnId } from "@polaris/protocol";
import { Predicate } from "effect";

export interface NavigatorWatch {
  /** Lead Turns a Watch Turn already covered. */
  readonly watched: ReadonlySet<TurnId>;
  /** The graph revision the Navigator last saw: its attach, then each watch. */
  readonly revision: number;
  /** Lead Turns a Navigator message started, by the Turn's start time. */
  readonly messaged: ReadonlyMap<string, NavigatorExchange>;
  /** Counts graph changes seen after a Navigator exchange: its epoch moves on with each. */
  readonly epoch: number;
  /** Questions routed to the Navigator since the last watch, as `userQuestionKey`. */
  readonly asked: ReadonlySet<string>;
}

/** A Navigator message that started a Lead Turn. */
export interface NavigatorExchange {
  /** Exchanges with the same epoch had no graph change between them. */
  readonly epoch: number;
  /** When the graph first changed after it; null while it has not. */
  readonly changedAt: string | null;
}

/** How `asked` names a Worker's question. */
export const userQuestionKey = (attemptId: string, questionId: string) =>
  JSON.stringify([attemptId, questionId]);

type OperatorMessage = Extract<ConstellationEvent, { _tag: "OperatorMessageSent" }>;

/** Delivery and Navigator markers: they record that something was told, and change no Task. */
const MARKERS: ReadonlySet<ConstellationEvent["_tag"]> = new Set([
  "WorkerInputDelivered",
  "OperatorMessageResolved",
  "NotificationQueued",
  "LeadNotified",
  "NavigatorAttached",
  "NavigatorReleased",
  "NavigatorWatched",
  "QuestionEscalated",
  "AttemptStale",
  "AttemptFresh",
]);

const changesGraph = (event: ConstellationEvent) =>
  !MARKERS.has(event._tag) &&
  !(Predicate.isTagged(event, "OperatorMessageSent") && event.by === "navigator");

/** The first graph change after each Navigator-started Lead Turn closes its entry and its epoch. */
const changed = (watch: NavigatorWatch, at: string): NavigatorWatch =>
  [...watch.messaged.values()].every((e) => e.changedAt !== null)
    ? watch
    : {
        ...watch,
        epoch: watch.epoch + 1,
        messaged: new Map(
          [...watch.messaged].map(([start, e]) => [start, { ...e, changedAt: e.changedAt ?? at }])
        ),
      };

export const foldNavigatorWatch = (
  watch: NavigatorWatch | null,
  event: ConstellationEvent,
  at: string,
  leadSessionId: SessionId,
  before: { readonly sentMessages: ReadonlyMap<string, OperatorMessage> }
): NavigatorWatch | null => {
  if (Predicate.isTagged(event, "NavigatorAttached"))
    return {
      watched: new Set(),
      revision: event.revision,
      messaged: new Map(),
      epoch: 0,
      asked: new Set(),
    };

  if (watch === null || Predicate.isTagged(event, "NavigatorReleased")) return null;

  if (Predicate.isTagged(event, "NavigatorWatched"))
    return {
      ...watch,
      watched: new Set([...watch.watched, ...event.leadTurnIds]),
      revision: event.revision,
      asked: new Set(),
    };

  if (Predicate.isTagged(event, "NotificationQueued")) {
    const { item } = event.notification;

    return Predicate.isTagged(item, "Question") && item.routedTo === "navigator"
      ? {
          ...watch,
          asked: new Set([...watch.asked, userQuestionKey(item.attemptId, item.question.id)]),
        }
      : watch;
  }

  if (
    Predicate.isTagged(event, "WorkerInputDelivered") &&
    event.sessionId === leadSessionId &&
    before.sentMessages.get(event.id)?.by === "navigator"
  )
    return {
      ...watch,
      messaged: new Map([...watch.messaged, [event.at, { epoch: watch.epoch, changedAt: null }]]),
    };

  return changesGraph(event) ? changed(watch, at) : watch;
};
