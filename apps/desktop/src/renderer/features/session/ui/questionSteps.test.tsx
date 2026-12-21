/** An agent's question reads as Markdown in the card, and its answers go back as written (ENG-1731). */
import "../../../test/dom.testing.ts";
import { QuestionCard } from "@polaris/ui";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, mock, test } from "bun:test";
import type { QuestionView } from "../model/question.ts";
import { questionSteps } from "./questionSteps.tsx";

afterEach(cleanup);

const view = (question: string, labels: ReadonlyArray<string>, context: string | null = null) =>
  ({
    header: null,
    question,
    context,
    answers: labels.map((label) => ({
      label,
      value: label,
      recommended: false,
      description: `about ${label}`,
    })),
    multiSelect: false,
  }) satisfies QuestionView;

const show = async (v: QuestionView) => {
  const onAnswer = mock(() => undefined);

  const screen = render(
    <QuestionCard harness="claude" questions={questionSteps([v])} onAnswer={onAnswer} />
  );

  // The renderer is its own chunk.
  await act(async () => {
    await Promise.all([import("./markdown/Streamed.tsx"), import("./markdown/Inline.tsx")]);
  });

  return { ...screen, onAnswer };
};

test("the question's bold, code and list render, with no Markdown left in its words", async () => {
  const { container } = await show(
    view("**Is that OK?**\n\nOnly through `model-runtime`.\n\n- Either way", ["Yes"])
  );

  expect(container.querySelector("strong")?.textContent).toBe("Is that OK?");
  expect(container.querySelector("code")?.textContent).toBe("model-runtime");
  expect(container.querySelector("ul > li")?.textContent).toBe("Either way");
  expect(container.textContent).not.toMatch(/\*\*|`/);
});

test("two dollar amounts stay money, not a formula", async () => {
  const { container } = await show(view("A $100 monthly limit and a $20 daily one?", ["Yes"]));

  expect(container.textContent).toContain("A $100 monthly limit and a $20 daily one?");
  expect(container.querySelector("[data-slot=question-card] .polaris-md svg")).toBeNull();
});

test("an answer styles its code, and a link in it keeps its words but is not a link", async () => {
  const { getByRole, onAnswer } = await show(
    view("Which?", ["Use `bun test`", "See [the plan](https://example.com)"])
  );

  const first = getByRole("button", { name: /Use bun test/ });
  const second = getByRole("button", { name: /See the plan/ });

  expect(first.querySelector("code")?.textContent).toBe("bun test");
  expect(second.querySelector("a")).toBeNull();

  fireEvent.click(second);
  expect(onAnswer).toHaveBeenCalledWith([[1]], [null]);
});

test("an answer that would parse as a list or heading shows as written", async () => {
  const { getByRole } = await show(view("Which?", ["1. Keep it", "# 2 of them"]));

  expect(getByRole("button", { name: /1\. Keep it/ })).toBeDefined();
  expect(getByRole("button", { name: /# 2 of them/ })).toBeDefined();
});
