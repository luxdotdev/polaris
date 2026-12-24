import type { Attempt, AttemptId, ConstellationNotification, SessionId } from "@polaris/protocol";
import { Effect, Match } from "effect";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { admitAttributedText } from "../../store/attributedText.ts";
import type { PendingInput } from "./messages.ts";
import type { ProtectTransfer } from "../../store/EventStore.ts";
import { type LeadNames, loopNotificationLine } from "../loop/format.ts";
import { loopNotificationSources } from "../taskSources.ts";
import { constellationName } from "../statusPrivacy.ts";
import { plainQuestionId } from "../plan.ts";
import { notificationLine } from "./format.ts";

export const PRIVATE_RESULT_WITHHELD =
  "Private worker details were withheld. The user can review them in the constellation.";

export const withholdTransfer: ProtectTransfer = () => Effect.succeed(false);

export const attemptSession = (record: ConstellationRecord, id: AttemptId) =>
  record.graph.attempts.find((attempt) => attempt.id === id)?.sessionId;

export const localInputText = Effect.fnUntraced(function* (
  record: ConstellationRecord,
  input: PendingInput,
  protect: ProtectTransfer
) {
  const operator = record.messages.get(input.id);
  const peer = record.peers.get(input.id);

  if (operator === undefined && peer === undefined) return input.text;
  const peerAuthor = peer === undefined ? undefined : attemptSession(record, peer.from);

  const sources =
    operator === undefined
      ? peerAuthor === undefined
        ? undefined
        : [peerAuthor]
      : record.operatorSources.get(input.id);

  const body = operator?.text ?? peer?.text ?? "";

  return (yield* admitAttributedText(sources, input.sessionId, protect, body.trim() !== ""))
    ? input.text
    : PRIVATE_RESULT_WITHHELD;
});

export const notificationState = (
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
    Match.tag("Loop", (i) => loopNotificationLine(record, i, (_, hasText) => !hasText)),
    Match.orElse(() => `${task}: updated.`)
  );
};

const settledSources = (
  record: ConstellationRecord,
  attempt: Attempt,
  state: Extract<ConstellationNotification["item"], { _tag: "Settled" }>["state"]
) => {
  if (state === "review" || state === "accepted") {
    const inspection = attempt.inspection;

    return inspection?.reason?.trim() || inspection?.mergeRefusal?.trim()
      ? [inspection.sessionId]
      : [];
  }

  const reason = state === "rejected" ? attempt.rejectionReason : attempt.settleReason;

  return reason?.trim() ? record.outcomeSources.get(attempt.id) : [];
};

/** Attribute the prose format.ts selected, not the notification's addressee. */
export const notificationSources = (
  record: ConstellationRecord,
  notification: ConstellationNotification,
  constellations?: LeadNames["constellations"]
): ReadonlyArray<SessionId> | undefined => {
  const attempt = (id: AttemptId) => record.graph.attempts.find((a) => a.id === id);

  const fromWorker = (id: AttemptId, hasText: boolean) => {
    if (!hasText) return [];
    const author = attempt(id);

    return author === undefined ? undefined : [author.sessionId];
  };

  /** An older question's id is text its worker chose (V-81). */
  const idHasText = (id: string) => !plainQuestionId(id);

  return Match.value(notification.item).pipe(
    Match.tag("QuestionAnswered", (i) => {
      const asker = fromWorker(i.attemptId, idHasText(i.questionId));
      const teller = i.text.trim() === "" ? [] : record.operatorSources.get(notification.id);

      return asker === undefined || teller === undefined ? undefined : [...asker, ...teller];
    }),
    Match.tag("OperatorMessage", (i) =>
      i.text.trim() === "" ? [] : record.operatorSources.get(i.messageId)
    ),
    Match.tag("Question", (i) =>
      fromWorker(i.attemptId, i.question.text.trim() !== "" || idHasText(i.question.id))
    ),
    Match.tag("Blocked", (i) => fromWorker(i.attemptId, i.reason.trim() !== "")),
    Match.tag("Proposal", (i) => fromWorker(i.attemptId, record.proposals.has(i.proposalId))),
    Match.tag("Settled", (i) => {
      const author = attempt(i.attemptId);

      return author === undefined ? undefined : settledSources(record, author, i.state);
    }),
    Match.tag("Loop", (i) => loopNotificationSources(record, i, constellations)),
    Match.tag("Approved", "Stopped", () => []),
    Match.exhaustive
  );
};

/** The name a Lead update opens with, admitted like the lines under it. */
export const digestName = Effect.fnUntraced(function* (
  record: ConstellationRecord,
  protect: ProtectTransfer
) {
  const admitted = yield* admitAttributedText(
    record.nameSources,
    record.graph.leadSessionId,
    protect,
    true
  );

  return constellationName(record, () => admitted);
});

export const digestLines = Effect.fnUntraced(function* (
  record: ConstellationRecord,
  protect: ProtectTransfer,
  constellations?: LeadNames["constellations"]
) {
  let withheld = false;

  const lines = yield* Effect.forEach(record.graph.pendingNotifications, (notification) =>
    Effect.gen(function* () {
      const { item } = notification;
      const line = notificationLine(record, notification, constellations);

      const state = notificationState(record, item);

      if (
        line === state ||
        (yield* admitAttributedText(
          notificationSources(record, notification, constellations),
          record.graph.leadSessionId,
          protect,
          true
        ))
      )
        return line;
      withheld = true;

      return state;
    })
  );

  return withheld ? [...lines, PRIVATE_RESULT_WITHHELD] : lines;
});
