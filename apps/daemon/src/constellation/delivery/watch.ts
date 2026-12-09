/** The Navigator's window (ADR 0124): which ended Lead Turns it has yet to be shown, and when. */
import { LEAD_QUESTION_ATTEMPT_ID } from "@polaris/protocol";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { questionKey } from "../../store/constellation.ts";
import type { SessionRecord } from "../../store/model.ts";
import { type NavigatorSignal, userQuestionKey } from "../../store/navigatorWatch.ts";
import { DIGEST_CEILING_MS, DIGEST_DEBOUNCE_MS } from "./format.ts";
import { watchMessageExcerpt } from "./watchContent.ts";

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
 * What a Watch Turn would cover now; `key` changes whenever its inputs do.
 */
export const watchPending = (record: ConstellationRecord) => {
  const turnEnds = [...(record.watch?.pending ?? [])]
    .sort(
      ([, a], [, b]) =>
        Date.parse(a.endedAt) - Date.parse(b.endedAt) || a.endSequence - b.endSequence
    )
    .map(([turnId, { endedAt }]) => ({ turnId, endedAt }));

  const signals = [...(record.watch?.signals.values() ?? [])];
  const final = record.watch?.final ?? null;
  const questions = pendingUserQuestions(record);

  return {
    turnEnds,
    turnIds: turnEnds.map(({ turnId }) => turnId),
    questions,
    signals,
    final,
    key: JSON.stringify([
      [...(record.watch?.pending.entries() ?? [])],
      questions.map((q) => userQuestionKey(q.attemptId, q.question.id)),
    ]),
  };
};

/** Routine Lead Turns are folded for at most this long, even through a restart. */
export const NAVIGATOR_DIGEST_CEILING_MS = 30 * 60_000;

/** An absolute deadline from committed facts. Routine Turns cannot restart the wake debounce. */
export const watchWindow = (record: ConstellationRecord): number | null => {
  if (record.watch === null) return null;
  const { pending, signals, final } = record.watch;

  if (final !== null) return Date.parse(final.at);
  let firstEnd = Infinity;

  const replies = [];

  for (const { endedAt, reply, ceiling } of pending.values()) {
    if (ceiling) firstEnd = Math.min(firstEnd, Date.parse(endedAt));

    if (reply) replies.push({ at: endedAt });
  }

  const at = Math.min(
    firstEnd + NAVIGATOR_DIGEST_CEILING_MS,
    wakeDeadline(record, pendingUserQuestions(record), [...signals.values(), ...replies])
  );

  return Number.isFinite(at) ? at : null;
};

const wakeDeadline = (
  record: ConstellationRecord,
  questions: ReturnType<typeof pendingUserQuestions>,
  signals: ReadonlyArray<{ readonly at: string; readonly immediate?: boolean }>
) => {
  const arrivals = [...signals].map(({ at }) => Date.parse(at));

  let blocking = signals.reduce(
    (first, signal) => (signal.immediate === true ? Math.min(first, Date.parse(signal.at)) : first),
    Infinity
  );

  for (const q of questions) {
    const at = Date.parse(record.watch!.asked.get(userQuestionKey(q.attemptId, q.question.id))!);
    arrivals.push(at);

    if (q.question.blocking) blocking = Math.min(blocking, at);
  }

  const [first, ...rest] = arrivals.sort((a, b) => a - b);

  if (first === undefined) return Infinity;
  const ceiling = first + (record.graph.settings.claimCoalescingMs ?? DIGEST_CEILING_MS);
  let at = Math.min(blocking, first + DIGEST_DEBOUNCE_MS, ceiling);

  // A later signal joins an already-due digest without postponing it, even after restart.
  for (const arrival of rest) {
    if (arrival >= at) break;
    at = Math.min(blocking, arrival + DIGEST_DEBOUNCE_MS, ceiling);
  }

  return at;
};

/** How a Watch Turn reaches the Navigator now, or null while the window holds for its return. */
export const watchRoute = (
  navigator: SessionRecord | undefined,
  canSteer: boolean,
  final = false
): "turn" | "steer" | null => {
  if (navigator === undefined) return null;

  if (navigator.turns.some((t) => t.status === "working"))
    return !final && canSteer && navigator.session.state === "working" ? "steer" : null;

  // A final outcome can start a Dormant session, but still cannot borrow an in-flight Turn.
  const { state } = navigator.session;

  return state === "idle" || (final && state === "dormant") ? "turn" : null;
};

/** What a Watch Turn says: the Lead's last message, what changed, and what waits on the user. */
export const watchPrompt = (
  record: ConstellationRecord,
  input: {
    readonly leadTurns: number;
    readonly lastMessage: string;
    readonly status: string;
    readonly steered: boolean;
    readonly signals?: ReadonlyArray<NavigatorSignal>;
    readonly final?: boolean;
  }
) => {
  const message = input.lastMessage.trim();
  const signals = input.signals ?? [];

  const wake = [...new Set(signals.map(({ cause }) => cause))].join(", ");

  const title =
    input.final === true ? "the Constellation ended" : wake || "a question for the user";

  // All captured signals are receipted, so each text signal needs an excerpt here.
  const direct = signals.flatMap(({ cause, text }) =>
    text === undefined || cause === "Navigator re-ask" ? [] : [watchMessageExcerpt(text)]
  );

  const notes = signals.find(({ cause }) => cause === "Navigator re-ask")?.text;

  const questions = record.graph.openQuestions.filter((q) => q.question.to === "user");

  const task = (id: string) =>
    id === LEAD_QUESTION_ATTEMPT_ID
      ? "Lead (task: @lead)"
      : (record.graph.attempts.find((a) => a.id === id)?.taskId ?? id);

  const escalated = (q: (typeof questions)[number]) =>
    record.questions.get(questionKey(q.attemptId, q.question.id))?.escalated === true;

  return [
    ...(input.steered
      ? [
          "This update arrived during your Turn. Fold it into your current work; it is not a new request.",
        ]
      : []),
    ...(input.leadTurns === 0
      ? [`Polaris · ${record.graph.name} · ${title}`]
      : [
          `Polaris · ${record.graph.name} · the Lead ended ${input.leadTurns === 1 ? "a Turn" : `${input.leadTurns} Turns`}`,
          ...(message === ""
            ? ["The Lead ended without a message."]
            : ["The Lead's last message:", watchMessageExcerpt(message)]),
        ]),
    "",
    ...(wake === "" ? [] : [`Wake: ${wake}.`]),
    ...(direct.length === 0 ? [] : ["Lead messages and questions from its Turn text:", ...direct]),
    ...(notes === undefined || input.final === true ? [] : [notes]),
    input.status,
    ...(questions.length === 0
      ? []
      : [
          "",
          "Questions waiting on the user:",
          ...questions.map(
            (q) =>
              `${task(q.attemptId)} asks (questionId ${q.question.id.replace(/\s+/g, " ").trim()}${q.question.blocking ? ", blocking" : ""}${escalated(q) ? ", escalated: only the user answers" : ""}): ${q.question.text.replace(/\s+/g, " ").trim()}`
          ),
        ]),
    "",
    input.final === true
      ? "The Constellation ended. Write a short, self-contained outcome summary as your reply. Call notify exactly once with that outcome so the user receives it. You no longer act on the Constellation’s behalf."
      : "Next: answer what the user's instructions already settle, message the Lead if it needs steering, and tell the user only what needs them, with message_user. Put choices in options, not in your Turn text.",
  ].join("\n");
};
