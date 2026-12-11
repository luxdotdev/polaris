import { act, fireEvent, within } from "@testing-library/react";
import { forEveryCombination } from "@polaris/view-state/testing";
import { describe, expect, test } from "bun:test";
import { Commands } from "../../../commands.ts";
import { subagentSendMode } from "./subagentComposer.tsx";
import {
  child,
  commands,
  modelOf,
  mount,
  own0,
  pane,
  resetAfterEach,
  settle,
  type,
  view,
} from "./polarisSubagentOutput.testing.tsx";

resetAfterEach();

const queuedTurn = (prompt: string) =>
  Commands.SendTurn({ sessionId: child, prompt, attachments: [], queue: true });

describe("the Subagent tab's composer, while its own session works", () => {
  test("with no Turn running to steer yet, a Harness that steers queues the message instead of dropping Enter", async () => {
    // Its SessionState says working; the Turn that will run hasn't arrived on the feed.
    const own = modelOf([view("c0", { status: "completed" })], own0());
    const { screen, bridge } = mount({ steers: true, own });

    await settle();
    type(screen, "neon", "Check the error paths too");
    fireEvent.click(pane(screen).getByRole("button", { name: "Queue" }));
    await settle();

    expect(commands(bridge)).toEqual([queuedTurn("Check the error paths too")]);
  });

  test("while its Harness's answer on steering is pending, nothing sends: it doesn't queue what would steer", async () => {
    // Between its Turns nothing asks for the listing; it then never answers in this test.
    const { screen, bridge, feed, own } = mount({ steers: true, working: false });

    await settle();
    bridge.answer("harness.models", () => new Promise(() => undefined));
    feed(modelOf([view("c0", { status: "working" })], { ...own, state: "working" }));
    await settle();
    type(screen, "neon", "Skip the lexer");
    const field = pane(screen).getByRole("textbox", { name: "Message neon" });

    await act(async () => {
      fireEvent.keyDown(field, { key: "Enter" });
      await Bun.sleep(5);
    });

    expect(pane(screen).getByTestId("subagent-composer").getAttribute("data-mode")).toBe(
      "checking"
    );
    expect(commands(bridge)).toEqual([]);
  });
});

describe("a steer that didn't land", () => {
  test("Retry steers it again in its own row, which stays until it lands", async () => {
    const { screen, bridge } = mount({ steers: true });

    await settle();
    bridge.refuse("dispatch", { code: "Conflict", message: "The Harness was busy" });
    type(screen, "neon", "Skip the lexer");
    fireEvent.click(pane(screen).getByRole("button", { name: "Steer" }));
    await settle();
    bridge.answerOk("dispatch", { sequence: null });
    const failed = pane(screen).getByTestId("outgoing-failed");

    fireEvent.click(within(failed).getByRole("button", { name: "Retry" }));
    await settle();

    const steer = Commands.Steer({ sessionId: child, text: "Skip the lexer" });

    expect(commands(bridge)).toEqual([steer, steer]);
    expect(pane(screen).queryByTestId("outgoing-failed")).toBeNull();
    expect(pane(screen).getAllByTestId("outgoing")).toHaveLength(1);
  });
});

const DOMAINS = {
  away: [null, "Reconnecting to Devbox"],
  working: [false, true],
  steer: ["yes", "no", "checking"],
  turnRunning: [false, true],
} as const;

describe("subagentSendMode, over the gate, its session, the listing and its feed's Turn", () => {
  test("it steers exactly when the Harness steers and a Turn is running to take it", () => {
    forEveryCombination(DOMAINS, (input) => {
      expect(subagentSendMode(input).kind === "steer").toBe(
        input.away === null && input.working && input.steer === "yes" && input.turnRunning
      );
    });
  });

  test("it queues only once the Harness has answered, so nothing queues that would have steered", () => {
    forEveryCombination(DOMAINS, (input) => {
      const kind = subagentSendMode(input).kind;

      if (input.steer === "checking") expect(["queue", "steer"]).not.toContain(kind);

      expect(kind === "checking").toBe(
        input.away === null && input.working && input.steer === "checking"
      );
    });
  });
});
