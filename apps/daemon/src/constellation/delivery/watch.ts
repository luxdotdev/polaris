/** The Navigator's window (ADR 0124): which ended Lead Turns it has yet to be shown, and when. */
import type { SessionId, Turn, TurnId } from "@polaris/protocol";
import { attemptSource, workerText, type WorkerText } from "../statusPrivacy.ts";
import { type ConstellationRecord, questionKey } from "../../store/constellation.ts";
import type { SessionRecord } from "../../store/model.ts";
import { type NavigatorExchange, userQuestionKey } from "../../store/navigatorWatch.ts";
import { DIGEST_CEILING_MS, DIGEST_DEBOUNCE_MS, type DigestWindow } from "./format.ts";

type Sessions = ReadonlyMap<SessionId, SessionRecord>;

/** Navigator-message exchanges in a row, with nothing changed between them, that still wake it. */
const PING_PONG_LIMIT = 3;

/**
 * The loop guard: Lead replies to Navigator messages past the cap that changed nothing
 * themselves. A graph change (a new epoch) or a user Turn on the Lead restarts the count.
 */
const pastPingPongCap = (record: ConstellationRecord, turns: ReadonlyArray<Turn>) => {
  const messaged = record.watch?.messaged ?? new Map<string, NavigatorExchange>();
  const capped = new Set<TurnId>();
  let streak = 0;
  let epoch = -1;

  for (const turn of turns) {
    // A delivered message's TurnStarted commits at its WorkerInputDelivered's `at`.
    const exchange = messaged.get(turn.startedAt);

    if (exchange === undefined) {
      if (turn.trigger == null) streak = 0;
      continue;
    }

    if (exchange.epoch !== epoch) [streak, epoch] = [0, exchange.epoch];
    streak += 1;
    const { changedAt } = exchange;

    if (streak > PING_PONG_LIMIT && (changedAt === null || changedAt > (turn.endedAt ?? "")))
      capped.add(turn.id);
  }

  return capped;
};

/** The Lead's ended Turns no Watch Turn has covered, oldest first; none without a Navigator. */
export const unwatchedLeadTurns = (
  record: ConstellationRecord,
  sessions: Sessions
): ReadonlyArray<Turn> => {
  const { watch } = record;

  if (watch === null || record.graph.navigatorSessionId == null) return [];

  const turns = sessions.get(record.graph.leadSessionId)?.turns ?? [];

  return turns.filter((turn) => turn.endedAt !== null && !watch.watched.has(turn.id));
};

/** Whether an unwatched Lead Turn opens the window: one past the ping-pong cap only joins it. */
const opensWindow = (
  record: ConstellationRecord,
  sessions: Sessions,
  turns: ReadonlyArray<Turn>
) => {
  const capped = pastPingPongCap(record, sessions.get(record.graph.leadSessionId)?.turns ?? []);

  return turns.some((turn) => !capped.has(turn.id));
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

/**
 * What a Watch Turn would cover now; `key` changes whenever either list does. `empty` while
 * nothing opens the window: capped Lead Turns wait for the next Turn or question to carry them.
 */
export const watchPending = (record: ConstellationRecord, sessions: Sessions) => {
  const turns = unwatchedLeadTurns(record, sessions);
  const questions = pendingUserQuestions(record);

  return {
    turns,
    questions,
    empty: questions.length === 0 && !opensWindow(record, sessions, turns),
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
    readonly workerText?: WorkerText;
  }
) => {
  const message = input.lastMessage.trim();

  const questions = record.graph.openQuestions.filter((q) => q.question.to === "user");

  const questionText = (q: (typeof questions)[number]) =>
    workerText(
      input.workerText,
      attemptSource(record.graph.attempts, q.attemptId),
      q.question.text.replace(/\s+/g, " ").trim()
    );

  const task = (id: string) => record.graph.attempts.find((a) => a.id === id)?.taskId ?? id;

  const escalated = (q: (typeof questions)[number]) =>
    record.questions.get(questionKey(q.attemptId, q.question.id))?.escalated === true;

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
              `${task(q.attemptId)} asks (questionId ${q.question.id.replace(/\s+/g, " ").trim()}${q.question.blocking ? ", blocking" : ""}${escalated(q) ? ", escalated: only the user answers" : ""}): ${questionText(q)}`
          ),
        ]),
    "",
    "Next: answer what the user's instructions already settle, message the Lead if it needs steering, and tell the user only what needs them, with message_user.",
  ].join("\n");
};
