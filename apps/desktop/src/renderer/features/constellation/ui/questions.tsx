/**
 * A Lead chat's open questions to the user, pinned above its composer (ENG-345, option A): the
 * user answers a worker here as in Needs you, on this app's own connection, so it is theirs.
 */
import { hasClientCapability } from "../../bridge.ts";
import { AnswerAction } from "@polaris/protocol";
import { Button, PixelHandIcon, Textarea } from "@polaris/ui";
import { Match } from "effect";
import { useEffect } from "react";
import { constellationCommands } from "../client.ts";
import { type AskedQuestion, leadQuestions } from "../model/questions.ts";
import type { ConstellationRecord } from "../model/index.ts";
import {
  forgetClosedQuestions,
  questionAnswers,
  questionKey,
  type QuestionAnswerSnapshot,
  useQuestionAnswer,
} from "./questionAnswer.ts";

/** Past this many the rest wait in Needs you, so the conversation keeps its room. */
const SHOWN = 3;

interface QuestionProps {
  readonly hostKey: string;
  readonly constellationId: ConstellationRecord["constellation"]["id"];
  readonly asked: AskedQuestion;
}

const keyOf = ({ hostKey, constellationId, asked }: QuestionProps) =>
  questionKey(hostKey, constellationId, asked.attemptId, asked.question.id);

const AnswerField = ({
  props,
  answer,
}: {
  readonly props: QuestionProps;
  readonly answer: QuestionAnswerSnapshot;
}) => {
  const { hostKey, constellationId, asked } = props;
  const key = keyOf(props);
  const sending = answer.value === "sending";
  const ready = answer.context.text.trim() !== "" && !sending;

  const send = () =>
    void questionAnswers.submit(key, (text) =>
      constellationCommands.answer(
        hostKey,
        {
          constellationId,
          action: AnswerAction.cases.Question.make({
            attemptId: asked.attemptId,
            questionId: asked.question.id,
            text,
          }),
        },
        `Couldn't answer ${asked.taskId}`
      )
    );

  return (
    <div className="flex flex-col gap-1.5">
      <Textarea
        autoFocus
        aria-label={`Answer ${asked.taskId}`}
        value={answer.context.text}
        readOnly={sending}
        onChange={(e) => questionAnswers.type(key, e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && ready) send();

          if (e.key === "Escape") questionAnswers.cancel(key);
        }}
        className="text-caption min-h-[56px]"
      />
      <div className="flex items-center gap-2">
        <Button variant="primary" size="xs" disabled={!ready} onClick={send}>
          Send to {asked.taskId}
        </Button>
        <Button
          variant="ghost"
          size="xs"
          disabled={sending}
          onClick={() => questionAnswers.cancel(key)}
        >
          Cancel
        </Button>
        <span className="text-caption text-text-subtle ml-auto truncate">
          Sent as your answer · the lead is told
        </span>
      </div>
    </div>
  );
};

/** One question with its Answer field (Mission Control's Task preview shows it too). */
export const Question = (props: QuestionProps) => {
  const { asked } = props;
  const key = keyOf(props);
  const answer = useQuestionAnswer(key);

  return (
    <div
      className="border-hairline bg-surface-sunken rounded-row flex flex-col gap-1.5 border px-3 py-2"
      data-testid="lead-question"
    >
      <div className="flex items-center gap-2">
        <PixelHandIcon size={14} className="text-needs-you shrink-0" />
        <span className="text-label text-needs-you-text">{asked.taskId} asks you</span>
        {asked.question.blocking ? (
          <span className="text-caption text-text-subtle">blocking</span>
        ) : null}
        <span className="flex-1" />
        {Match.value(answer.value).pipe(
          // Answering is Desktop App only (ENG-1705); the question still shows.
          Match.when("asked", () =>
            hasClientCapability("localHostRpcs") ? (
              <Button size="xs" onClick={() => questionAnswers.open(key)}>
                Answer
              </Button>
            ) : null
          ),
          Match.when("sent", () => (
            <span className="text-caption text-text-subtle">Answer sent</span>
          )),
          Match.orElse(() => null)
        )}
      </div>
      <p className="text-label text-text-default break-words whitespace-pre-wrap">
        {asked.question.text}
      </p>
      {answer.value === "answering" || answer.value === "sending" ? (
        <AnswerField props={props} answer={answer} />
      ) : null}
    </div>
  );
};

/**
 * A question that closed takes its answer with it, sent or not: wherever a Constellation's
 * questions show (the Lead's dock, Mission Control's Task preview).
 */
export const useForgetClosedQuestions = (hostKey: string, record: ConstellationRecord) => {
  const constellationId = record.constellation.id;

  const open = leadQuestions(record.constellation)
    .map((q) => questionKey(hostKey, constellationId, q.attemptId, q.question.id))
    .join("\n");

  useEffect(() => {
    forgetClosedQuestions(hostKey, constellationId, new Set(open.split("\n")));
  }, [hostKey, constellationId, open]);
};

/** The dock: nothing while no question to the user is open. */
export const LeadQuestions = ({
  hostKey,
  record,
}: {
  readonly hostKey: string;
  readonly record: ConstellationRecord;
}) => {
  const asked = leadQuestions(record.constellation);

  useForgetClosedQuestions(hostKey, record);

  if (asked.length === 0) return null;

  const more = asked.length - SHOWN;

  return (
    <section aria-label="Questions for you" className="mx-panel mb-2 flex flex-col gap-1.5">
      {asked.slice(0, SHOWN).map((q) => (
        <Question
          key={`${q.attemptId}\u0000${q.question.id}`}
          hostKey={hostKey}
          constellationId={record.constellation.id}
          asked={q}
        />
      ))}
      {more > 0 ? (
        <span className="text-caption text-text-subtle px-1">{more} more in Needs you</span>
      ) : null}
    </section>
  );
};
