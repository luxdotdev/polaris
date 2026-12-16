import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  AnswerAction,
  AttemptId,
  ConstellationQuestion,
  LEAD_QUESTION_ATTEMPT_ID,
  OpenQuestion,
} from "@polaris/protocol";
import {
  type AnswerInput,
  installConstellationClient,
  ipcConstellationClient,
  type Outcome,
} from "../client.ts";
import { B1_QUESTION, C1 } from "../../sessions/preview/fixtures.ts";
import { startedRecord } from "../model/fold.ts";
import { questionAnswers } from "./questionAnswer.ts";
import { LeadQuestions } from "./questions.tsx";
import { standInBridge } from "../../bridge.ts";
import { actAs, CLIENTS } from "../../../test/client.testing.ts";

const sent: Array<{ readonly hostKey: string; readonly input: AnswerInput }> = [];

/** A Daemon that answers every `answer` with `outcome` and records what it was sent. */
const daemon = (outcome: Outcome) => {
  const refuse = () => Promise.resolve<Outcome>({ ok: false, message: "", fix: null });

  installConstellationClient({
    answer: (hostKey, input) => {
      sent.push({ hostKey, input });

      return Promise.resolve(outcome);
    },
    review: refuse,
    dispatch: refuse,
    message: refuse,
    setState: refuse,
    loop: refuse,
    note: refuse,
    startWorker: refuse,
  });
};

beforeEach(() => {
  sent.length = 0;
  daemon({ ok: true, summary: "Answered" });
});

afterEach(() => {
  cleanup();
  questionAnswers.clear();
  standInBridge(null);
  installConstellationClient(ipcConstellationClient);
});

const B2_TO_LEAD = new OpenQuestion({
  attemptId: AttemptId.make("c1-B2-1"),
  question: new ConstellationQuestion({
    id: "q-b2-lead",
    to: "lead",
    text: "Which base should I use?",
    blocking: false,
  }),
  askedAt: "2026-10-01T12:00:00Z",
});

/** C1 with B1's question to the user and B2's to the Lead. */
const record = () =>
  startedRecord(
    { ...C1.constellation, openQuestions: [...(C1.constellation.openQuestions ?? []), B2_TO_LEAD] },
    1
  );

const openAnswer = (text: string) => {
  render(<LeadQuestions hostKey="local" record={record()} />);
  fireEvent.click(screen.getByRole("button", { name: "Answer" }));
  const field = screen.getByLabelText("Answer B1");
  fireEvent.change(field, { target: { value: text } });

  return field;
};

test("the Lead chat shows only the questions addressed to the user, named by their Task", () => {
  render(<LeadQuestions hostKey="local" record={record()} />);

  const shown = screen.getAllByTestId("lead-question");

  expect(shown).toHaveLength(1);
  expect(shown[0]?.textContent).toContain("B1 asks you");
  expect(screen.getByText(B1_QUESTION.text)).not.toBeNull();
  expect(screen.queryByText("Which base should I use?")).toBeNull();
});

test.each(CLIENTS)("the %s shows the question; only the Desktop App offers Answer", (client) => {
  actAs(client);
  render(<LeadQuestions hostKey="local" record={record()} />);

  expect(screen.getByText(B1_QUESTION.text)).not.toBeNull();
  expect(screen.queryByRole("button", { name: "Answer" }) === null).toBe(client === "Web App");
});

test("an answer goes to the Lead's Host as the user's answer to that question", async () => {
  const field = openAnswer("  Yes, for one turn  ");
  fireEvent.keyDown(field, { key: "Enter", metaKey: true });

  await waitFor(() => expect(sent).toHaveLength(1));

  expect(sent[0]?.hostKey).toBe("local");
  expect(sent[0]?.input.constellationId).toBe(C1.constellation.id);
  expect(sent[0]?.input.action).toEqual(
    AnswerAction.cases.Question.make({
      attemptId: AttemptId.make("c1-B1-1"),
      questionId: B1_QUESTION.id,
      text: "Yes, for one turn",
    })
  );
  await waitFor(() => expect(screen.queryByLabelText("Answer B1")).toBeNull());
});

test("a Lead question is pinned when escalated and sends the reply to the Lead", async () => {
  const question = new ConstellationQuestion({
    id: "q1",
    to: "user",
    text: "Which data format should we use?",
    blocking: true,
  });

  const dock = (routedTo: "navigator" | "user") => (
    <LeadQuestions
      hostKey="local"
      record={startedRecord(
        {
          ...C1.constellation,
          openQuestions: [
            new OpenQuestion({
              attemptId: LEAD_QUESTION_ATTEMPT_ID,
              question,
              askedAt: "2026-10-01T12:00:00Z",
              routedTo,
            }),
          ],
        },
        1
      )}
    />
  );

  const view = render(dock("navigator"));

  expect(screen.queryByText(question.text)).toBeNull();
  view.rerender(dock("user"));
  fireEvent.click(screen.getByRole("button", { name: "Answer" }));
  fireEvent.change(screen.getByLabelText("Answer the lead"), { target: { value: "Use CSV." } });
  fireEvent.click(screen.getByRole("button", { name: "Send to the lead" }));

  await waitFor(() =>
    expect(sent).toMatchObject([
      {
        hostKey: "local",
        input: {
          constellationId: C1.constellation.id,
          action: AnswerAction.cases.Question.make({
            attemptId: LEAD_QUESTION_ATTEMPT_ID,
            questionId: question.id,
            text: "Use CSV.",
          }),
        },
      },
    ])
  );
});

test("a refused answer keeps the field and its text", async () => {
  daemon({ ok: false, message: "Question closed", fix: null });
  openAnswer("Yes");
  fireEvent.click(screen.getByRole("button", { name: "Send to B1" }));

  await waitFor(() => expect(sent).toHaveLength(1));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Send to B1" }).hasAttribute("disabled")).toBe(false)
  );
  expect(screen.getByDisplayValue("Yes")).toBe(screen.getByLabelText("Answer B1"));
});

/** A Daemon whose `answer` replies only when the test says so. */
const heldDaemon = () => {
  const replies: Array<(outcome: Outcome) => void> = [];
  const refuse = () => Promise.resolve<Outcome>({ ok: false, message: "", fix: null });

  installConstellationClient({
    answer: (hostKey, input) => {
      sent.push({ hostKey, input });

      return new Promise<Outcome>((resolve) => replies.push(resolve));
    },
    review: refuse,
    dispatch: refuse,
    message: refuse,
    setState: refuse,
    loop: refuse,
    note: refuse,
    startWorker: refuse,
  });

  return replies;
};

test("an answer the Daemon took leaves no Answer button while its event is on the way (02-8)", async () => {
  const replies = heldDaemon();
  openAnswer("Yes");
  fireEvent.click(screen.getByRole("button", { name: "Send to B1" }));
  await waitFor(() => expect(replies).toHaveLength(1));
  await act(async () => {
    replies[0]?.({ ok: true, summary: "Answered" });
  });

  await waitFor(() => expect(screen.queryByLabelText("Answer B1")).toBeNull());
  expect(screen.queryByRole("button", { name: "Answer" })).toBeNull();
  expect(screen.getByText("Answer sent")).not.toBeNull();
});

test("Escape and Cancel can't close the field while it sends, so a refusal keeps the text (02-8)", async () => {
  const replies = heldDaemon();
  const field = openAnswer("Use the main branch");
  fireEvent.click(screen.getByRole("button", { name: "Send to B1" }));
  await waitFor(() => expect(replies).toHaveLength(1));

  fireEvent.keyDown(field, { key: "Escape" });
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.getByLabelText("Answer B1")).not.toBeNull();

  await act(async () => {
    replies[0]?.({ ok: false, message: "Question closed", fix: null });
  });
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Send to B1" }).hasAttribute("disabled")).toBe(false)
  );
  expect(screen.getByDisplayValue("Use the main branch")).toBe(screen.getByLabelText("Answer B1"));
});
