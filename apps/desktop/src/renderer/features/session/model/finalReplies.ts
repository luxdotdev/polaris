// Portions adapted from pingdotgg/t3code@c3c8513 (MIT)
/**
 * Which replies stay in view when a finished Turn's work collapses (`turnWork.ts`): the last
 * one, the answer a short sign-off followed ("Done."), and a substantial one just before a
 * steer or a Subagent report. By length and structure only, never by wording.
 */
export type ReplyStep =
  | { readonly kind: "reply"; readonly id: string; readonly text: string }
  | { readonly kind: "steer" }
  /** A Turn the Harness started (background tasks reported) begins here. */
  | { readonly kind: "report" }
  /** A call agents make to tidy up after they have answered (a todo list, a notification). */
  | { readonly kind: "housekeeping" }
  | { readonly kind: "work" };

type Reply = Extract<ReplyStep, { readonly kind: "reply" }>;

const SIGN_OFF_MAX = 260;

const ANSWER_MIN = 180;

/** An answer this long stays across a real tool call before the sign-off. */
const LONG_ANSWER_MIN = 400;

const SUBSTANTIAL_MIN = 120;

const ANSWER_RATIO = 1.5;

const MAX_HOUSEKEEPING = 4;

const MAX_WORK = 1;

const STRUCTURE = /^#{1,6}\s+\S|^```|^\|.+\|\s*$/m;

const LIST_ITEM = /^\s*(?:[-*+]|\d+\.)\s+\S/gm;

const lengthOf = (reply: Reply) => reply.text.trim().length;

const isSignOff = (reply: Reply) =>
  lengthOf(reply) <= SIGN_OFF_MAX &&
  !STRUCTURE.test(reply.text) &&
  (reply.text.match(LIST_ITEM)?.length ?? 0) < 2;

/** The answer before a sign-off at `at`, past short messages, housekeeping and one real call. */
const answerBefore = (steps: ReadonlyArray<ReplyStep>, at: number, signOff: Reply) => {
  let housekeeping = 0;
  let work = 0;

  const answers = (reply: Reply) =>
    lengthOf(reply) >= (work > 0 ? LONG_ANSWER_MIN : ANSWER_MIN) &&
    lengthOf(reply) >= lengthOf(signOff) * ANSWER_RATIO;

  for (const step of steps.slice(0, at).toReversed()) {
    if (step.kind === "steer") return null;

    if (step.kind === "reply" && lengthOf(step) >= ANSWER_MIN) return answers(step) ? step : null;

    if (step.kind === "housekeeping") housekeeping++;

    if (step.kind === "work") work++;

    if (housekeeping > MAX_HOUSEKEEPING || work > MAX_WORK) return null;
  }

  return null;
};

/** The ids of the replies that stay in view. */
export const finalReplies = (steps: ReadonlyArray<ReplyStep>): ReadonlySet<string> => {
  const kept = new Set<string>();

  steps.forEach((step, n) => {
    const before = steps[n - 1];

    if (step.kind !== "steer" && step.kind !== "report") return;

    if (before?.kind === "reply" && lengthOf(before) >= SUBSTANTIAL_MIN) kept.add(before.id);
  });

  const at = steps.findLastIndex((step) => step.kind === "reply");
  const last = steps[at];

  if (last?.kind !== "reply") return kept;
  kept.add(last.id);
  const answer = isSignOff(last) ? answerBefore(steps, at, last) : null;

  if (answer !== null) kept.add(answer.id);

  return kept;
};
