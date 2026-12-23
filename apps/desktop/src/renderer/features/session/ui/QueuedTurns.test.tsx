import "../../../test/dom.testing.ts";
import { Actor, QueuedTurn, TurnId } from "@polaris/protocol";
import { dismissToast, Toaster } from "@polaris/ui";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { at, sessionId } from "../../../store/fixtures.testing.ts";
import { QueuedTurns } from "./QueuedTurns.tsx";

afterEach(() => {
  cleanup();
  dismissToast();
});

const queued = new QueuedTurn({
  id: TurnId.make("q1"),
  sessionId,
  prompt: "Fix the retry",
  attachments: [],
  actor: Actor.cases.Client.make({}),
  queuedAt: at,
  editedAt: null,
  approves: true,
});

const mount = (accepts = true) => {
  const edits: Array<string> = [];

  render(<Toaster />);

  const screen = render(
    <QueuedTurns
      queue={{ turns: [queued], paused: false }}
      viewer={{ kind: "owner" }}
      names={{ owner: null, selfPersonId: null }}
      onCancel={() => undefined}
      onEdit={(_, prompt) => {
        edits.push(prompt);

        return accepts;
      }}
      onResume={null}
    />
  );

  fireEvent.click(screen.getByText("Edit"));

  return { screen, edits };
};

describe("editing a queued turn", () => {
  test("an edit to /btw isn't saved as the turn: it stays open, with why", async () => {
    const { screen, edits } = mount();
    const box = screen.getByLabelText("Queued turn");

    fireEvent.change(box, { target: { value: "/btw why the retry?" } });
    fireEvent.keyDown(box, { key: "Enter" });
    fireEvent.click(screen.getByText("Save"));

    // SAFETY: the queued turn's editor is an input.
    expect([edits, (screen.getByLabelText("Queued turn") as HTMLInputElement).value]).toEqual([
      [],
      "/btw why the retry?",
    ]);
    expect(
      await within(document.body).findAllByText(
        /A queued turn can't be an aside/,
        {},
        { timeout: 10_000 }
      )
    ).not.toHaveLength(0);
  });

  test("any other edit saves", () => {
    const { screen, edits } = mount();
    const box = screen.getByLabelText("Queued turn");

    fireEvent.change(box, { target: { value: "Fix the retry, then the timeout" } });
    fireEvent.keyDown(box, { key: "Enter" });

    expect(edits).toEqual(["Fix the retry, then the timeout"]);
  });

  test("an edit the gate refuses at the click stays open with its text", () => {
    const { screen, edits } = mount(false);
    const box = screen.getByLabelText("Queued turn");

    fireEvent.change(box, { target: { value: "Fix the retry, then the timeout" } });
    fireEvent.click(screen.getByText("Save"));

    // SAFETY: the queued turn's editor is an input.
    expect([edits, (screen.getByLabelText("Queued turn") as HTMLInputElement).value]).toEqual([
      ["Fix the retry, then the timeout"],
      "Fix the retry, then the timeout",
    ]);
  });
});
