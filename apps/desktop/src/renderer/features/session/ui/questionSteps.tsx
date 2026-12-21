/** A request's questions as the card's steps, the agent's words rendered as Markdown (ENG-1731). */
import type { QuestionStep } from "@polaris/ui";
import { isHeading, type QuestionView } from "../model/question.ts";
import { InlineMarkdown, Markdown } from "./markdown/index.tsx";

export const questionSteps = (views: ReadonlyArray<QuestionView>): ReadonlyArray<QuestionStep> =>
  views.map((v) => ({
    header: v.header,
    question: (
      <div data-md-as={isHeading(v.question) ? "heading" : "prose"}>
        <Markdown text={v.question} live={false} />
      </div>
    ),
    context:
      v.context === null ? null : (
        <div data-md-as="quiet">
          <Markdown text={v.context} live={false} />
        </div>
      ),
    answers: v.answers.map((a) => ({
      label: <InlineMarkdown text={a.label} />,
      recommended: a.recommended,
      description: a.description === null ? null : <InlineMarkdown text={a.description} />,
    })),
    multiSelect: v.multiSelect,
  }));
