import { Predicate } from "effect";
import { LEAD_QUESTION_ATTEMPT_ID } from "../../../protocol/src/constellation/domain.ts";
import type { ConstellationEvent } from "../../../protocol/src/constellation/events.ts";
import type { ReplayGroup } from "./mapping.ts";

type Message = Extract<ConstellationEvent, { _tag: "OperatorMessageSent" }>;

type StateChanged = Extract<ConstellationEvent, { _tag: "ConstellationStateChanged" }>;

export const mapStateChange = ({ state, by }: StateChanged): string =>
  state === "paused" && by !== undefined
    ? `ConstellationPaused(${JSON.stringify(by)})`
    : `ConstellationStateChanged(${JSON.stringify(state)})`;

/** An answer is a message that names its question; `by` is null on logs older than the field. */
const answered = (g: ReplayGroup, message: Message): Array<string> => {
  if (message.questionId == null) return [];

  const source = Predicate.isTagged(message.target, "Worker")
    ? message.target.attemptId
    : Predicate.isTagged(message.target, "Lead")
      ? LEAD_QUESTION_ATTEMPT_ID
      : null;

  return source === null
    ? []
    : [
        `QuestionAnswered({ id: ${g.questionId(source, message.questionId)}, by: ${JSON.stringify(message.by ?? "user")} })`,
      ];
};

export const mapOperatorInput = (g: ReplayGroup, message: Message): Array<string> => {
  const answers = answered(g, message);

  if (!Predicate.isTagged(message.target, "Worker") && !Predicate.isTagged(message.target, "All"))
    return answers;

  return [
    `OperatorWorkerInput({ id: ${g.inputs.id(message.id)}, by: ${JSON.stringify(message.by ?? "")}, shared: ${message.actor != null} })`,
    ...answers,
  ];
};
