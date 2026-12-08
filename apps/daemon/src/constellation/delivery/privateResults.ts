import type {
  AttemptId,
  ConstellationEvent,
  ConstellationNotification,
  EventEnvelope,
  SessionId,
} from "@polaris/protocol";
import { Effect, Match, Predicate } from "effect";
import { graphEvent, type ConstellationRecord } from "../../store/constellation.ts";
import type { PendingInput } from "./messages.ts";
import type { ProtectTransfer } from "../../store/EventStore.ts";
import { notificationLine } from "./format.ts";

export const PRIVATE_RESULT_WITHHELD =
  "Private worker details were withheld. The user can review them in the constellation.";

export const withholdTransfer: ProtectTransfer = () => Effect.succeed(false);

export const attemptSession = (record: ConstellationRecord, id: AttemptId) =>
  record.graph.attempts.find((attempt) => attempt.id === id)?.sessionId;

export const leadInputText = Effect.fnUntraced(function* (
  record: ConstellationRecord,
  input: PendingInput,
  protect: ProtectTransfer
) {
  const peer = record.peers.get(input.id);
  const source = peer === undefined ? undefined : attemptSession(record, peer.from);

  return source !== undefined &&
    input.sessionId === record.graph.leadSessionId &&
    !(yield* protect(source, input.sessionId))
    ? PRIVATE_RESULT_WITHHELD
    : input.text;
});

const notificationState = (
  record: ConstellationRecord,
  item: ConstellationNotification["item"]
) => {
  const task =
    "attemptId" in item
      ? (record.graph.attempts.find((attempt) => attempt.id === item.attemptId)?.taskId ?? "Worker")
      : "Worker";

  return Match.value(item).pipe(
    Match.tag("Settled", ({ state }) => `${task}: ${state}.`),
    Match.tag(
      "Approved",
      () => `${task}: approved by the user. Review the Claim before accepting.`
    ),
    Match.tag("Blocked", () => `${task}: blocked.`),
    Match.tag("Question", ({ question }) => `${task}: question for ${question.to}.`),
    Match.tag("Proposal", () => `${task}: proposal pending.`),
    Match.tag("QuestionAnswered", () => `${task}: question answered.`),
    Match.orElse(() => `${task}: updated.`)
  );
};

export const digestLines = Effect.fnUntraced(function* (
  record: ConstellationRecord,
  protect: ProtectTransfer
) {
  let withheld = false;

  const lines = yield* Effect.forEach(record.graph.pendingNotifications, (notification) =>
    Effect.gen(function* () {
      const { item } = notification;
      const line = notificationLine(record, notification);

      const source =
        "attemptId" in item && !Predicate.isTagged(item, "Stopped")
          ? attemptSession(record, item.attemptId)
          : undefined;

      const state = notificationState(record, item);

      if (
        source === undefined ||
        line === state ||
        (yield* protect(source, record.graph.leadSessionId))
      )
        return line;
      withheld = true;

      return state;
    })
  );

  return withheld ? [...lines, PRIVATE_RESULT_WITHHELD] : lines;
});

// Only events whose rendered Watch line can include Worker-authored text need a source.
const eventAuthor = Match.type<ConstellationEvent>().pipe(
  Match.tag(
    "AttemptProgressed",
    "AttemptClaimed",
    "AttemptBlocked",
    "AttemptSettled",
    (e) => e.attemptId
  ),
  Match.tag("PeerMessage", (e) => e.from),
  Match.tag("TaskProposed", (e) => e.by),
  Match.tag("LogbookNoted", (e) => (e.author === "worker" ? e.attemptId : null)),
  Match.orElse(() => null)
);

export const watchResults = Effect.fnUntraced(function* (
  record: ConstellationRecord,
  events: ReadonlyArray<EventEnvelope>,
  since: number,
  navigator: SessionId,
  protect: ProtectTransfer
) {
  const canCopy = (attemptId: AttemptId) => {
    const source = attemptSession(record, attemptId);

    return source === undefined ? Effect.succeed(true) : protect(source, navigator);
  };

  const visible = yield* Effect.filter(events, (envelope) => {
    const event = graphEvent(envelope.event);
    const author = event === null || event.revision <= since ? null : eventAuthor(event);

    return author === null ? Effect.succeed(true) : canCopy(author);
  });

  const questions = record.graph.openQuestions.filter(({ question }) => question.to === "user");

  const withheld = yield* Effect.filter(questions, ({ attemptId }) =>
    Effect.map(canCopy(attemptId), (allowed) => !allowed)
  );

  return {
    visible,
    withheldQuestions: new Set(withheld),
    withheld: visible.length < events.length || withheld.length !== 0,
  };
});
