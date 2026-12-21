import { type HTMLAttributes, type ReactNode, useState } from "react";

import { PixelHandIcon } from "../../icons/pixel";
import { CheckIcon } from "../../icons/nucleo/ui";
import { ChevronLeftIcon } from "../../icons/nucleo/ui-more";
import { cn } from "../../lib/cn";
import { harnessHue, type Harness } from "../../lib/hue";
import { Button } from "../ui/button";
import { NeedsYouStrip } from "./needs-you-strip";

export interface QuestionAnswer {
  readonly label: ReactNode;
  /** A line under the label saying what choosing it means. */
  readonly description?: ReactNode;
  readonly recommended?: boolean;
}

/** One question of a request; a Harness may ask several at once. */
export interface QuestionStep {
  /** A short tag ("Scope"). */
  readonly header?: ReactNode;
  readonly question: ReactNode;
  /** Why it asks, in a sentence or two. */
  readonly context?: ReactNode;
  readonly answers: readonly QuestionAnswer[];
  /** Several answers may be chosen; they are confirmed with Next (or Send on the last). */
  readonly multiSelect?: boolean;
}

/** Where the card is: the question on screen, and each question's picks or typed answer. */
export interface QuestionProgress {
  readonly step: number;
  readonly picks: ReadonlyArray<ReadonlyArray<number>>;
  /** An answer typed in place of a pick (in the composer), per question; null where none. */
  readonly typed: ReadonlyArray<string | null>;
  /** The answer went out and the request is still open: nothing more may be sent. */
  readonly sent?: boolean;
}

export const startProgress = (count: number): QuestionProgress => ({
  step: 0,
  picks: Array.from({ length: count }, () => []),
  typed: Array.from({ length: count }, () => null),
});

export type QuestionEvent =
  | { readonly type: "pick"; readonly index: number }
  /** Next, or Send on the last question: multi-select only. */
  | { readonly type: "confirm" }
  | { readonly type: "back" }
  /** The answer didn't reach the Harness: the card asks again. */
  | { readonly type: "refused" };

export interface QuestionStepped {
  readonly progress: QuestionProgress;
  /** True once, when the last question's answer is to be sent. */
  readonly answer: boolean;
}

/**
 * The card's pure decider (21-1): the next progress and, on the last question, the answer to
 * send. `multi` says, per question, whether several answers may be chosen.
 */
export const stepQuestion = (
  progress: QuestionProgress,
  event: QuestionEvent,
  multi: ReadonlyArray<boolean>
): QuestionStepped => {
  const step = Math.min(progress.step, multi.length - 1);
  const at = step === progress.step ? progress : { ...progress, step };
  const stay = { progress: at, answer: false };

  if (at.sent === true)
    return event.type === "refused" ? { progress: { ...at, sent: false }, answer: false } : stay;
  const chosen = progress.picks[step] ?? [];

  const advance = (next: QuestionProgress) =>
    step >= multi.length - 1
      ? { progress: { ...next, step, sent: true }, answer: true }
      : { progress: { ...next, step: step + 1 }, answer: false };

  if (event.type === "back")
    return step > 0 ? { progress: { ...at, step: step - 1 }, answer: false } : stay;

  if (event.type === "confirm")
    return multi[step] === true && (chosen.length > 0 || (progress.typed[step] ?? null) !== null)
      ? advance(at)
      : stay;

  if (event.type === "refused") return stay;
  const mine = multi[step] === true ? toggle(chosen, event.index) : [event.index];

  const next = {
    ...at,
    picks: progress.picks.map((p, n) => (n === step ? mine : p)),
    typed: progress.typed.map((t, n) => (n === step ? null : t)),
  };

  return multi[step] === true ? { progress: next, answer: false } : advance(next);
};

export interface QuestionCardProps extends Omit<HTMLAttributes<HTMLDivElement>, "title"> {
  readonly harness: Harness;
  readonly questions: readonly QuestionStep[];
  /**
   * Once every question has an answer: the chosen indexes and typed answers, per question. Sent
   * once; a promise answering false (or rejecting) says it didn't go, and the card asks again.
   */
  readonly onAnswer?: (
    picks: ReadonlyArray<ReadonlyArray<number>>,
    typed: ReadonlyArray<string | null>
  ) => void | Promise<boolean>;
  /** Set to hold the progress outside the card (a composer answers its current question). */
  readonly progress?: QuestionProgress;
  readonly onProgressChange?: (progress: QuestionProgress) => void;
  /** "18m". */
  readonly age?: ReactNode;
}

/**
 * A Harness's question in the conversation: a needs-you dithered header strip, then numbered
 * answer rows with the recommended one filled (DESIGN.md, Needs You inbox). Several questions
 * are asked one at a time ("1 of 2", Back); a pick moves on, and the last sends them all.
 * An answer typed in the composer stands in for a pick on the question on screen.
 */
/** What the card offers on the question on screen (ADR 0145); `back` is whether Back shows. */
export type QuestionView =
  /** The answer went out: every row is disabled and the footer says so. */
  | { readonly kind: "sent"; readonly step: number }
  /** Single-select: a pick moves on, or sends on the last question. */
  | { readonly kind: "pick"; readonly step: number; readonly back: boolean }
  /** Multi-select: picks toggle, and Next (or Send on the last) confirms once one is chosen. */
  | {
      readonly kind: "check";
      readonly step: number;
      readonly back: boolean;
      readonly confirm: "Next" | "Send";
      readonly ready: boolean;
    };

/** The card's view from its progress and which questions are multi-select; null with none. */
export const questionViewOf = (
  progress: QuestionProgress,
  multi: ReadonlyArray<boolean>
): QuestionView | null => {
  if (multi.length === 0) return null;
  const step = Math.min(progress.step, multi.length - 1);

  if (progress.sent === true) return { kind: "sent", step };
  const back = step > 0;

  if (multi[step] !== true) return { kind: "pick", step, back };

  const answered =
    (progress.picks[step] ?? []).length > 0 || (progress.typed[step] ?? null) !== null;

  return {
    kind: "check",
    step,
    back,
    confirm: step >= multi.length - 1 ? "Send" : "Next",
    ready: answered,
  };
};

type ViewOf<K extends QuestionView["kind"]> = Extract<QuestionView, { kind: K }>;

/** Renders a view through a handler per kind; a missing kind is a type error. */
const matchView = <R,>(
  view: QuestionView,
  cases: { readonly [K in QuestionView["kind"]]: (view: ViewOf<K>) => R }
): R =>
  // SAFETY: `view.kind` selects the handler written for exactly that member of the union.
  (cases[view.kind] as (view: QuestionView) => R)(view);

export function QuestionCard({
  harness,
  questions,
  onAnswer,
  progress,
  onProgressChange,
  age,
  className,
  ...props
}: QuestionCardProps) {
  const { held, multi, dispatch } = useQuestion(questions, progress, onProgressChange, onAnswer);
  const view = questionViewOf(held, multi);
  const current = view === null ? undefined : questions[view.step];

  if (view === null || current === undefined) return null;
  const { step } = view;
  const chosen = held.picks[step] ?? [];
  const typedHere = held.typed[step] ?? null;
  const multiSelect = view.kind === "check";

  const footer = matchView<ReactNode>(view, {
    sent: () => (
      <p className="text-caption text-text-subtle" data-testid="question-sent">
        Answer sent
      </p>
    ),
    pick: ({ back }) => (back ? <StepFooter back={() => dispatch({ type: "back" })} /> : null),
    check: ({ back, confirm, ready }) => (
      <StepFooter
        back={back ? () => dispatch({ type: "back" }) : null}
        confirm={{ label: confirm, ready, run: () => dispatch({ type: "confirm" }) }}
      />
    ),
  });

  return (
    <div
      data-slot="question-card"
      data-view={view.kind}
      data-dither-hover=""
      className={cn(
        "flex flex-col overflow-clip rounded-card border border-hairline bg-surface-raised",
        className
      )}
      {...props}
    >
      <NeedsYouStrip
        icon={<PixelHandIcon size={14} className="text-needs-you shrink-0" />}
        trailing={
          <>
            {questions.length > 1 ? (
              <span className="text-caption text-text-subtle tabular shrink-0">
                {step + 1} of {questions.length}
              </span>
            ) : null}
            {age === undefined ? null : (
              <span className="text-caption text-text-subtle tabular shrink-0">{age}</span>
            )}
          </>
        }
      >
        {harnessHue(harness).name} needs an answer
      </NeedsYouStrip>
      <div className="flex flex-col gap-3 p-3.5">
        <div className="flex flex-col gap-1">
          {isAbsent(current.header) ? null : (
            <p className="text-caption text-text-subtle">{current.header}</p>
          )}
          <div className="text-heading-sm text-text-strong [overflow-wrap:anywhere]">
            {current.question}
          </div>
        </div>
        {isAbsent(current.context) ? null : (
          <div className="text-body text-text-subtle">{current.context}</div>
        )}
        <ol className="flex flex-col gap-1.5">
          {current.answers.map((answer, index) => (
            <li key={index}>
              <AnswerRow
                answer={answer}
                index={index}
                multiSelect={multiSelect}
                disabled={view.kind === "sent"}
                filled={typedHere === null && isFilled(answer, index, chosen, multiSelect)}
                checked={typedHere === null && chosen.includes(index)}
                onPick={() => dispatch({ type: "pick", index })}
              />
            </li>
          ))}
          {typedHere === null ? null : (
            <li
              className="rounded-row bg-primary text-primary-foreground flex min-h-9 items-center gap-2.5 px-3 py-1.5"
              data-testid="typed-answer"
            >
              <span className="text-label min-w-0 flex-1 [overflow-wrap:anywhere]">
                {typedHere}
              </span>
              <span className="text-caption shrink-0 opacity-70">Your answer</span>
            </li>
          )}
        </ol>
        {footer}
      </div>
    </div>
  );
}

/** The progress the card shows, held by the caller or the card, and the events that move it. */
const useQuestion = (
  questions: readonly QuestionStep[],
  progress: QuestionProgress | undefined,
  onProgressChange: QuestionCardProps["onProgressChange"],
  onAnswer: QuestionCardProps["onAnswer"]
) => {
  const [own, setOwn] = useState(() => progress ?? startProgress(questions.length));

  // Progress the caller stops holding stays where it was, not where the card last moved it.
  if (progress !== undefined && progress !== own) setOwn(progress);
  const held = progress ?? own;
  const multi = questions.map((q) => q.multiSelect === true);

  const set = (next: QuestionProgress) => {
    setOwn(next);
    onProgressChange?.(next);
  };

  const dispatch = (event: QuestionEvent) => {
    const next = stepQuestion(held, event, multi);

    if (next.progress === held) return;
    set(next.progress);

    if (!next.answer) return;
    const went = onAnswer?.(next.progress.picks, next.progress.typed);

    if (went === undefined) return;
    const refused = () => set(stepQuestion(next.progress, { type: "refused" }, multi).progress);

    went.then((ok) => (ok ? undefined : refused()), refused);
  };

  return { held, multi, dispatch };
};

const isAbsent = (node: ReactNode): node is null | undefined => node === null || node === undefined;

const toggle = (chosen: ReadonlyArray<number>, index: number): ReadonlyArray<number> =>
  chosen.includes(index)
    ? chosen.filter((i) => i !== index)
    : [...chosen, index].sort((a, b) => a - b);

/** Single-select fills the pick (after Back) or else the recommended one; multi-select its checks. */
const isFilled = (
  answer: QuestionAnswer,
  index: number,
  chosen: ReadonlyArray<number>,
  multiSelect: boolean
): boolean => {
  if (multiSelect || chosen.length > 0) return chosen.includes(index);

  return answer.recommended === true;
};

const AnswerRow = ({
  answer,
  index,
  multiSelect,
  disabled,
  filled,
  checked,
  onPick,
}: {
  readonly answer: QuestionAnswer;
  readonly index: number;
  readonly multiSelect: boolean;
  readonly disabled: boolean;
  readonly filled: boolean;
  readonly checked: boolean;
  readonly onPick: () => void;
}) => (
  <button
    type="button"
    disabled={disabled}
    onClick={onPick}
    {...(multiSelect ? { role: "checkbox", "aria-checked": checked } : {})}
    className={cn(
      "flex min-h-9 w-full cursor-default items-center gap-2.5 rounded-row border px-3 py-1.5 text-left select-none",
      filled
        ? "border-transparent bg-primary text-primary-foreground hover:bg-primary/90"
        : "border-hairline text-text-default hover:bg-fill-hover"
    )}
  >
    {multiSelect ? (
      <span className="flex size-3.5 shrink-0 items-center justify-center rounded-[3px] border border-current opacity-70">
        {checked ? <CheckIcon size={10} /> : null}
      </span>
    ) : (
      <span className="text-micro tabular font-medium opacity-70">{index + 1}</span>
    )}
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="text-label [overflow-wrap:anywhere]">{answer.label}</span>
      {isAbsent(answer.description) ? null : (
        <span className="text-caption [overflow-wrap:anywhere] opacity-70">
          {answer.description}
        </span>
      )}
    </span>
    {answer.recommended === true ? (
      <span className="text-caption shrink-0 opacity-70">Recommended</span>
    ) : null}
  </button>
);

const StepFooter = ({
  back,
  confirm = null,
}: {
  readonly back: (() => void) | null;
  readonly confirm?: {
    readonly label: string;
    readonly ready: boolean;
    readonly run: () => void;
  } | null;
}) => (
  <div className="flex items-center gap-2">
    {back === null ? null : (
      <Button variant="ghost" size="xs" className="text-text-default px-1.5" onClick={back}>
        <ChevronLeftIcon size={12} />
        Back
      </Button>
    )}
    <span className="flex-1" />
    {confirm === null ? null : (
      <Button variant="primary" size="xs" disabled={!confirm.ready} onClick={confirm.run}>
        {confirm.label}
      </Button>
    )}
  </div>
);
