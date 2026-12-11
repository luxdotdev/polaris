/** 21-1: one answer per question request, whoever holds the progress. */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, mock, test } from "bun:test";

import { forEveryCombination } from "@polaris/view-state/testing";

import {
  type QuestionProgress,
  QuestionCard,
  type QuestionStep,
  questionViewOf,
  startProgress,
  stepQuestion,
} from "./question-card";

afterEach(cleanup);

const ONE: readonly QuestionStep[] = [
  {
    question: "Monthly or annually?",
    answers: [{ label: "Annual", recommended: true }, { label: "Monthly" }],
  },
];

const TWO: readonly QuestionStep[] = [
  { question: "Which history?", answers: [{ label: "Own" }, { label: "Host" }] },
  {
    question: "Which tools?",
    multiSelect: true,
    answers: [{ label: "Search" }, { label: "Read" }],
  },
];

const answered = () =>
  mock(
    (_picks: ReadonlyArray<ReadonlyArray<number>>, _typed: ReadonlyArray<string | null>) =>
      undefined
  );

test("a second click after the last answer sends nothing more", () => {
  const onAnswer = answered();

  const { getByText } = render(
    <QuestionCard harness="claude" questions={ONE} onAnswer={onAnswer} />
  );

  fireEvent.click(getByText("Annual"));
  fireEvent.click(getByText("Monthly"));

  expect(onAnswer.mock.calls).toEqual([[[[0]], [null]]]);
});

test("Send on a multi-select last question sends once, and Back no longer walks away from it", () => {
  const onAnswer = answered();

  const { getByText, getByRole, queryByRole, container } = render(
    <QuestionCard harness="claude" questions={TWO} onAnswer={onAnswer} />
  );

  fireEvent.click(getByText("Host"));
  fireEvent.click(getByText("Read"));
  fireEvent.click(getByRole("button", { name: "Send" }));
  fireEvent.click(getByText("Search"));
  queryByRole("button", { name: "Send" })?.click();
  queryByRole("button", { name: "Back" })?.click();

  expect(onAnswer.mock.calls).toEqual([
    [
      [[1], [1]],
      [null, null],
    ],
  ]);
  expect(container.textContent).toContain("Which tools?");
});

test("a card remounted with the progress its caller kept stays answered", () => {
  const onAnswer = answered();
  let kept: QuestionProgress | undefined;

  const card = () => (
    <QuestionCard
      harness="claude"
      questions={ONE}
      onAnswer={onAnswer}
      {...(kept === undefined ? {} : { progress: kept })}
      onProgressChange={(next) => {
        kept = next;
      }}
    />
  );

  const first = render(card());

  fireEvent.click(first.getByText("Monthly"));
  first.unmount();

  const second = render(card());

  fireEvent.click(second.getByText("Annual"));
  expect(onAnswer).toHaveBeenCalledTimes(1);
});

test("a refused answer opens the card again for another", async () => {
  let accept = false;
  const onAnswer = mock(async () => accept);

  const { getByText } = render(
    <QuestionCard harness="claude" questions={ONE} onAnswer={onAnswer} />
  );

  fireEvent.click(getByText("Monthly"));
  await act(async () => undefined);
  accept = true;
  fireEvent.click(getByText("Annual"));

  expect(onAnswer).toHaveBeenCalledTimes(2);
});

test("a typed answer on a multi-select question leaves no box ticked", () => {
  const progress = { ...startProgress(1), picks: [[0]], typed: ["Neither"] };

  const { getAllByRole } = render(
    <QuestionCard
      harness="claude"
      questions={[{ question: "Which tools?", multiSelect: true, answers: [{ label: "Search" }] }]}
      progress={progress}
    />
  );

  expect(getAllByRole("checkbox").map((b) => b.getAttribute("aria-checked"))).toEqual(["false"]);
});

test("progress the caller stops holding keeps the step it had reached", () => {
  const progress = { ...startProgress(2), step: 1, picks: [[1], []] };
  const view = render(<QuestionCard harness="claude" questions={TWO} progress={progress} />);

  view.rerender(<QuestionCard harness="claude" questions={TWO} />);

  expect(view.container.textContent).toContain("2 of 2");
  expect(view.container.textContent).toContain("Which tools?");
});

test("progress the caller sets after mount is what the card shows and answers from", () => {
  const onAnswer = answered();
  const view = render(<QuestionCard harness="claude" questions={TWO} onAnswer={onAnswer} />);

  view.rerender(
    <QuestionCard
      harness="claude"
      questions={TWO}
      onAnswer={onAnswer}
      progress={{ ...startProgress(2), step: 1, picks: [[0], [1]] }}
    />
  );
  view.rerender(<QuestionCard harness="claude" questions={TWO} onAnswer={onAnswer} />);
  expect(view.container.textContent).toContain("Which tools?");

  fireEvent.click(view.getByRole("button", { name: "Send" }));
  expect(onAnswer.mock.calls).toEqual([
    [
      [[0], [1]],
      [null, null],
    ],
  ]);
});

test("a sent card offers nothing; Back shows past the first question; Send only on the last", () => {
  forEveryCombination(
    {
      multi: [[], [false], [true], [false, true], [true, false]],
      step: [0, 1, 5],
      sent: [false, true],
      chosen: [[], [1]],
      typed: [null, "Neither"],
    },
    ({ multi, step, sent, chosen, typed }) => {
      const view = questionViewOf(
        { step, picks: multi.map(() => chosen), typed: multi.map(() => typed), sent },
        multi
      );

      if (multi.length === 0) return expect(view).toBeNull();
      const shown = Math.min(step, multi.length - 1);

      expect(view?.step).toBe(shown);
      expect(view?.kind).toBe(sent ? "sent" : multi[shown] === true ? "check" : "pick");

      if (view === null || view.kind === "sent") return;
      expect(view.back).toBe(shown > 0);

      if (view.kind !== "check") return;
      expect(view.confirm).toBe(shown === multi.length - 1 ? "Send" : "Next");
      expect(view.ready).toBe(chosen.length > 0 || typed !== null);
    }
  );
});

test("an answer goes out once, from the last question, and a sent card moves only when refused", () => {
  forEveryCombination(
    {
      multi: [[false], [true], [false, true], [true, false]],
      step: [0, 1, 5],
      sent: [false, true],
      chosen: [[], [1]],
      typed: [null, "Neither"],
      event: [
        { type: "pick", index: 0 },
        { type: "confirm" },
        { type: "back" },
        { type: "refused" },
      ],
    },
    ({ multi, step, sent, chosen, typed, event }) => {
      const before: QuestionProgress = {
        step,
        picks: multi.map(() => chosen),
        typed: multi.map(() => typed),
        sent,
      };

      const { progress, answer } = stepQuestion(before, event, multi);
      const lastStep = multi.length - 1;

      expect(progress.step).toBeLessThanOrEqual(lastStep);
      expect(answer).toBe(!sent && progress.sent === true);

      if (answer) expect(progress.step).toBe(lastStep);

      const shown = { ...before, step: Math.min(step, lastStep) };

      if (sent)
        expect(progress).toEqual(event.type === "refused" ? { ...shown, sent: false } : shown);
    }
  );
});
