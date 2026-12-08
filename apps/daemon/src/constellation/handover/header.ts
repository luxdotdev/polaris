import {
  Attempt,
  Constellation,
  type AttemptId,
  type ConstellationNotification,
  type SessionId,
} from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import type { ConstellationRecord } from "../../store/constellation.ts";
import type { ProtectTransfer } from "../../store/EventStore.ts";
import type { SessionRecord } from "../../store/model.ts";
import { attemptData, graphData } from "../data.ts";
import { notificationLine } from "../delivery/format.ts";
import { notificationState, withholdTransfer } from "../delivery/privateResults.ts";
import { operatorRecipients } from "../heldMessages.ts";
import { statusOutline } from "../status.ts";
import {
  attemptSource,
  claimMetadata,
  hasClaimText,
  withheldQuestion,
  workerText,
  type WorkerText,
} from "../statusPrivacy.ts";

export const handoverWorkerText = Effect.fnUntraced(function* (
  record: ConstellationRecord,
  to: SessionId,
  protect: ProtectTransfer = withholdTransfer
): Effect.fn.Return<WorkerText> {
  const sources = new Set(record.graph.attempts.map((a) => a.sessionId));
  // In the writer decision the new Lead does not exist yet, so a fenced source is withheld.
  const visible = new Set(yield* Effect.filter(sources, (source) => protect(source, to)));

  return (source, hasText) =>
    !hasText || (source !== undefined && source !== to && visible.has(source));
});

const queuedLine = (
  record: ConstellationRecord,
  notice: ConstellationNotification,
  allow: WorkerText
) => {
  const { id, item } = notice;

  const projected =
    Predicate.isTagged(item, "Blocked") ||
    Predicate.isTagged(item, "Proposal") ||
    Predicate.isTagged(item, "Question") ||
    Predicate.isTagged(item, "Settled");

  return `${id}: ${
    projected && !allow(attemptSource(record.graph.attempts, item.attemptId), true)
      ? notificationState(record, item)
      : notificationLine(record, notice)
  }`;
};

const outlineRecord = (record: ConstellationRecord, allow: WorkerText): ConstellationRecord => ({
  ...record,
  graph: new Constellation({
    ...graphData(record.graph),
    attempts: record.graph.attempts.map((a) =>
      a.settleReason === null || allow(a.sessionId, true)
        ? a
        : new Attempt({ ...attemptData(a), settleReason: null })
    ),
  }),
});

const gateLines = (record: ConstellationRecord, allow: WorkerText) =>
  record.graph.attempts.flatMap((a) => {
    if (
      a.sessionId !== record.graph.leadSessionId ||
      !(a.state === "working" || a.state === "blocked" || a.state === "review") ||
      !record.graph.tasks.some((t) => t.id === a.taskId && t.kind === "gate")
    )
      return [];
    const receipts = a.claim?.receipts ?? a.receipts;

    return [
      `Gate ${a.taskId} was in progress at handover: re-run it. Recorded receipts: ${JSON.stringify(allow(a.sessionId, receipts.length > 0) ? receipts : [])}`,
    ];
  });

/** This structured header comes from the folded log even when the old Harness cannot summarize. */
export const handoverHeader = (
  record: ConstellationRecord,
  to: SessionId,
  summary: string,
  sessions: ReadonlyMap<SessionId, SessionRecord>,
  allow: WorkerText = (_, hasText) => !hasText
) => {
  const { graph } = record;
  const source = (id: AttemptId) => attemptSource(graph.attempts, id);

  return [
    `Polaris handover · ${graph.name} · revision ${graph.revision}`,
    `You are the new Lead (${to}), replacing ${graph.leadSessionId}. Existing workers continue their Attempts.`,
    statusOutline(outlineRecord(record, allow), sessions, undefined, { workerText: allow }),
    ...gateLines(record, allow),
    "Claims awaiting review:",
    ...graph.attempts.flatMap((a) => {
      if (a.state !== "review") return [];

      const claim =
        a.claim === null || allow(a.sessionId, hasClaimText(a.claim))
          ? a.claim
          : claimMetadata(a.claim);

      return [`${a.taskId} · ${a.id}: ${JSON.stringify(claim)}`];
    }),
    ...graph.attempts.flatMap((a) =>
      a.state === "accepted" && a.mergedHead != null
        ? [`${a.taskId} · ${a.id}: accepted ${a.mergedHead}`]
        : []
    ),
    "Open questions:",
    ...graph.openQuestions.map(
      ({ attemptId, question }) =>
        `${attemptId}: ${JSON.stringify(allow(source(attemptId), true) ? question : withheldQuestion(question))}`
    ),
    "Queued digest items (still queued):",
    ...graph.pendingNotifications.map((n) => queuedLine(record, n, allow)),
    "Every message in transit:",
    ...[...record.messages.values()].map((m) =>
      JSON.stringify({ ...m, recipients: operatorRecipients(record, m) })
    ),
    ...[...record.peers].map(([id, m]) =>
      JSON.stringify({ id, ...m, text: workerText(allow, source(m.from), m.text) })
    ),
    `Settings: ${JSON.stringify(graph.settings)}`,
    summary === ""
      ? "The previous Lead could not provide a summary. Continue from the recorded facts above."
      : `Previous Lead's summary:\n${summary}`,
    "Next: read status, review pending Claims and answer open questions. Resume oversight without restarting existing workers.",
  ].join("\n");
};
