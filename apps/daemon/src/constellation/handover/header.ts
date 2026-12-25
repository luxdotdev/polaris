import { type AttemptId, type ConstellationNotification, type SessionId } from "@polaris/protocol";
import type { ConstellationRecord } from "../../store/constellation.ts";
import type { SessionRecord } from "../../store/model.ts";
import { notificationLine } from "../delivery/format.ts";
import { notificationSources, notificationState } from "../delivery/privateResults.ts";
import { operatorRecipients } from "../heldMessages.ts";
import { hasClaimText } from "../claimText.ts";
import type { LeadNames } from "../loop/format.ts";
import { statusOutline } from "../status.ts";
import {
  allowsSources,
  attemptSource,
  claimMetadata,
  constellationName,
  withheldQuestion,
  sourcedText,
  workerText,
  type WorkerText,
} from "../statusPrivacy.ts";

const queuedLine = (
  record: ConstellationRecord,
  notice: ConstellationNotification,
  allow: WorkerText,
  constellations?: LeadNames["constellations"]
) => {
  const { id, item } = notice;

  const line = notificationLine(record, notice, constellations);
  const state = notificationState(record, item);

  return `${id}: ${allowsSources(allow, notificationSources(record, notice, constellations), line !== state) ? line : state}`;
};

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
  allow: WorkerText = (_, hasText) => !hasText,
  constellations?: LeadNames["constellations"]
) => {
  const { graph } = record;
  const source = (id: AttemptId) => attemptSource(graph.attempts, id);

  return [
    `Polaris handover · ${constellationName(record, allow)} · revision ${graph.revision}`,
    `You are the new Lead (${to}), replacing ${graph.leadSessionId}. Existing workers continue their Attempts.`,
    statusOutline(record, sessions, undefined, { workerText: allow, constellations }),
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
        `${attemptId}: ${JSON.stringify(allow(source(attemptId), question.text !== "") ? question : withheldQuestion(question))}`
    ),
    "Queued digest items (still queued):",
    ...graph.pendingNotifications.map((n) => queuedLine(record, n, allow, constellations)),
    "Every message in transit:",
    ...[...record.messages.values()].map((m) =>
      JSON.stringify({
        ...m,
        text: sourcedText(allow, record.operatorSources.get(m.id), m.text),
        recipients: operatorRecipients(record, m),
      })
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
