/** The Navigator's window (ADR 0122): which ended Lead Turns it has yet to be shown, and when. */
import type { SessionId, Turn } from "@polaris/protocol";
import type { ConstellationRecord } from "../../store/constellation.ts";
import type { SessionRecord } from "../../store/model.ts";
import { userQuestionKey } from "../../store/navigatorWatch.ts";
import { DIGEST_CEILING_MS, DIGEST_DEBOUNCE_MS, type DigestWindow } from "./format.ts";

type Sessions = ReadonlyMap<SessionId, SessionRecord>;

/**
 * The loop guard: a Lead Turn a Navigator message started, with no graph change before it
 * ended, is the Lead's reply to the Navigator and wakes no one.
 */
const answersNavigator = (record: ConstellationRecord, turn: Turn) => {
  const changedAt = record.watch?.messaged.get(turn.startedAt);

  return changedAt !== undefined && (changedAt === null || changedAt > (turn.endedAt ?? ""));
};

/** The Lead's ended Turns no Watch Turn has covered, oldest first; none without a Navigator. */
export const unwatchedLeadTurns = (
  record: ConstellationRecord,
  sessions: Sessions
): ReadonlyArray<Turn> => {
  const { watch } = record;

  if (watch === null || record.graph.navigatorSessionId == null) return [];

  return (sessions.get(record.graph.leadSessionId)?.turns ?? []).filter(
    (turn) =>
      turn.endedAt !== null && !watch.watched.has(turn.id) && !answersNavigator(record, turn)
  );
};

/**
 * Questions to the user asked while the Navigator is attached, still open and not yet in a
 * Watch Turn. The fold of `NotificationQueued` is the entry point: routing one needs no call here.
 */
export const pendingUserQuestions = (record: ConstellationRecord) => {
  const asked = record.watch?.asked;

  if (asked === undefined || asked.size === 0 || record.graph.navigatorSessionId == null) return [];

  return record.graph.openQuestions.filter(
    (q) => q.question.to === "user" && asked.has(userQuestionKey(q.attemptId, q.question.id))
  );
};

/** What a Watch Turn would cover now; `key` changes whenever either list does. */
export const watchPending = (record: ConstellationRecord, sessions: Sessions) => {
  const turns = unwatchedLeadTurns(record, sessions);
  const questions = pendingUserQuestions(record);

  return {
    turns,
    questions,
    empty: turns.length === 0 && questions.length === 0,
    key: JSON.stringify([
      turns.map((t) => t.id),
      questions.map((q) => userQuestionKey(q.attemptId, q.question.id)),
    ]),
  };
};

/**
 * The digest's rule on the Navigator: each Lead Turn that ends, or question to the user,
 * restarts the debounce. A blocking question skips it, as it does for the Lead.
 */
export const watchWindow = (
  record: ConstellationRecord,
  sessions: Sessions
): DigestWindow | null => {
  const pending = watchPending(record, sessions);

  if (pending.empty) return null;
  const ceilingMs = record.graph.settings.claimCoalescingMs ?? DIGEST_CEILING_MS;

  return {
    burst: pending.key,
    debounceMs: pending.questions.some((q) => q.question.blocking)
      ? Math.min(record.graph.settings.questionCoalescingMs ?? 0, ceilingMs)
      : Math.min(DIGEST_DEBOUNCE_MS, ceilingMs),
    ceilingMs,
  };
};

/** How a Watch Turn reaches the Navigator now, or null while the window holds for its return. */
export const watchRoute = (
  navigator: SessionRecord | undefined,
  canSteer: boolean
): "turn" | "steer" | null => {
  if (navigator === undefined) return null;

  if (navigator.turns.some((t) => t.status === "working"))
    return canSteer && navigator.session.state === "working" ? "steer" : null;

  // Dormant, Failed, Limited and Needs You hold: the user brings the Navigator back, not Polaris.
  return navigator.session.state === "idle" ? "turn" : null;
};

const MESSAGE_LIMIT = 4000;

/** What a Watch Turn says: the Lead's last message, what changed, and what waits on the user. */
export const watchPrompt = (
  record: ConstellationRecord,
  input: {
    readonly leadTurns: number;
    readonly lastMessage: string;
    readonly status: string;
    readonly steered: boolean;
  }
) => {
  const message = input.lastMessage.trim();

  const questions = record.graph.openQuestions.filter((q) => q.question.to === "user");
  const task = (id: string) => record.graph.attempts.find((a) => a.id === id)?.taskId ?? id;

  return [
    ...(input.steered
      ? [
          "This update arrived during your Turn. Fold it into your current work; it is not a new request.",
        ]
      : []),
    ...(input.leadTurns === 0
      ? [`Polaris · ${record.graph.name} · a question for the user`]
      : [
          `Polaris · ${record.graph.name} · the Lead ended ${input.leadTurns === 1 ? "a Turn" : `${input.leadTurns} Turns`}`,
          ...(message === ""
            ? ["The Lead ended without a message."]
            : [
                "The Lead's last message:",
                message.length > MESSAGE_LIMIT ? `${message.slice(0, MESSAGE_LIMIT)}…` : message,
              ]),
        ]),
    "",
    input.status,
    ...(questions.length === 0
      ? []
      : [
          "",
          "Questions waiting on the user:",
          ...questions.map(
            (q) =>
              `${task(q.attemptId)} asks (questionId ${q.question.id.replace(/\s+/g, " ").trim()}${q.question.blocking ? ", blocking" : ""}): ${q.question.text.replace(/\s+/g, " ").trim()}`
          ),
        ]),
    "",
    "Next: answer what the user's instructions already settle, message the Lead if it needs steering, and tell the user only what needs them.",
  ].join("\n");
};
