import { TurnId, TurnItem, TurnTrigger } from "@polaris/protocol";
import { act, fireEvent, within } from "@testing-library/react";
import { expect, test } from "bun:test";
import { Commands } from "../../../commands.ts";
import { emptySessionModel, type SessionModel } from "../../../store/sessionModel.ts";
import { initialState, sessionKey } from "../../../store/store.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { fetchModels } from "../../harness/listings.ts";
import { SENDING_AS_TURN } from "./outgoing.tsx";
import {
  child,
  commands,
  modelOf,
  mount,
  own0,
  pane,
  queued,
  resetAfterEach,
  settle,
  steerTurn,
  type,
  view,
} from "./polarisSubagentOutput.testing.tsx";
import { asPlain } from "../../../store/plain.ts";
import { CATCHING_UP, gateOpen } from "./subagentGate.ts";
import { drained } from "../drain.testing.ts";

resetAfterEach();

const reading = () =>
  steerTurn([TurnItem.cases.AssistantMessage.make({ id: "m0", text: "Reading parser.ts" })]);

/** Its own feed as a reconnect or reopen leaves it: what it showed, not caught up yet. */
const catchingUp = (model: SessionModel): SessionModel => ({ ...model, synchronized: false });

test("while its feed catches up on a connected Host, Stop waits and sends nothing", async () => {
  const m = mount({ own: catchingUp(modelOf(reading(), own0())) });
  const { screen, bridge } = m;

  await settle();

  const stop = pane(screen).getByTestId("subagent-stop-unable");

  expect(stop.getAttribute("aria-label")).toBe(`Stop neon: ${CATCHING_UP}`);
  expect(pane(screen).queryByTestId("subagent-stop")).toBeNull();
  fireEvent.click(stop);
  expect(commands(bridge)).toEqual([]);

  // Caught up, one click sends one: the click that waited sent nothing.
  m.feed(modelOf(reading(), m.own));
  fireEvent.click(pane(screen).getByTestId("subagent-stop"));
  await settle();
  expect(commands(bridge)).toEqual([
    Commands.Interrupt({ sessionId: child, turnId: TurnId.make("c0") }),
  ]);
});

test("before its first Snapshot lands, Stop waits too and the moon stands still", async () => {
  const m = mount({ own: emptySessionModel });
  const { screen, bridge } = m;

  const moon = () =>
    screen.getByTestId("output-tab-subagent").querySelector("[data-working], [data-moving]");

  await settle();

  expect(pane(screen).getByTestId("subagent-stop-unable")).not.toBeNull();
  expect(pane(screen).getByTestId("subagent-status").textContent).toBe(CATCHING_UP);
  expect(moon() === null).toBe(true);
  fireEvent.click(pane(screen).getByTestId("subagent-stop-unable"));
  expect(commands(bridge)).toEqual([]);

  m.feed(modelOf(reading(), m.own));
  expect(moon() === null).toBe(false);
  fireEvent.click(pane(screen).getByTestId("subagent-stop"));
  await settle();
  expect(commands(bridge)).toEqual([
    Commands.Interrupt({ sessionId: child, turnId: TurnId.make("c0") }),
  ]);
});

test("a paused queue stays readable while its feed catches up, and Resume and Cancel wait", async () => {
  const stopped = [view("c0", { prompt: "Review the parser split", status: "interrupted" })];

  const paused = {
    ...modelOf(stopped, { ...own0(), state: "idle" }),
    queuedTurns: [asPlain(queued("q1", "Then check the lexer"))],
  };

  const { screen, bridge, feed } = mount({ working: false, own: catchingUp(paused) });

  await settle();

  expect(pane(screen).getByTestId("queued-turn").textContent).toContain("Then check the lexer");
  const resume = pane(screen).getByTestId("queue-resume");
  const cancel = pane(screen).getByTestId("queued-turn-cancel");

  expect(resume.hasAttribute("disabled")).toBe(true);
  expect(cancel.hasAttribute("disabled")).toBe(true);
  expect(resume.getAttribute("title")).toBe(CATCHING_UP);
  fireEvent.click(resume);
  fireEvent.click(cancel);
  expect(commands(bridge)).toEqual([]);

  feed(paused);
  fireEvent.click(pane(screen).getByTestId("queue-resume"));
  fireEvent.click(pane(screen).getByTestId("queued-turn-cancel"));
  await settle();
  expect(commands(bridge)).toEqual([
    Commands.ResumeQueue({ sessionId: child }),
    Commands.CancelQueuedTurn({ sessionId: child, turnId: TurnId.make("q1") }),
  ]);
});

test("an open queue edit keeps its text while its feed catches up, and saves once it is current", async () => {
  const withQueue = (model: SessionModel): SessionModel => ({
    ...model,
    queuedTurns: [asPlain(queued("q1", "Then check the lexer"))],
  });

  const m = mount({ own: withQueue(modelOf(reading(), own0())) });
  await settle();
  fireEvent.click(within(pane(m.screen).getByTestId("queued-turn")).getByText("Edit"));
  const box = () => pane(m.screen).getByRole<HTMLInputElement>("textbox", { name: "Queued turn" });
  const save = () => within(pane(m.screen).getByTestId("queued-turn")).getByText("Save");
  fireEvent.change(box(), { target: { value: "Then check the lexer and the parser" } });
  m.feed(catchingUp(withQueue(modelOf(reading(), m.own))));
  await settle();

  expect(save().closest("button")?.getAttribute("title")).toBe(CATCHING_UP);
  fireEvent.click(save());
  fireEvent.keyDown(box(), { key: "Enter" });
  await settle();

  expect([commands(m.bridge), box().value]).toEqual([[], "Then check the lexer and the parser"]);
  m.feed(withQueue(modelOf(reading(), m.own)));
  await settle();
  fireEvent.click(save());
  await settle();

  expect(commands(m.bridge)).toEqual([
    Commands.EditQueuedTurn({
      sessionId: child,
      turnId: TurnId.make("q1"),
      prompt: "Then check the lexer and the parser",
    }),
  ]);
  expect(pane(m.screen).queryByLabelText("Queued turn")).toBeNull();
});

/** Steers, has the Daemon refuse it, and returns the failed row. */
const failSteer = async (m: ReturnType<typeof mount>, text: string) => {
  m.bridge.refuse("dispatch", { code: "Conflict", message: "The turn already ended" });
  type(m.screen, "neon", text);
  fireEvent.click(pane(m.screen).getByRole("button", { name: "Steer" }));
  await settle();

  return () => pane(m.screen).getByTestId("outgoing-failed");
};

/**
 * Ends its Turn, so a failed steer offers "Send as next turn". A failed refresh keeps the listing
 * that says it steers (06-11), so the Turn ending is what turns the steer into a next Turn.
 */
const turnOver = async (m: ReturnType<typeof mount>) => {
  m.feed(modelOf([view("c0", { prompt: "Review the parser split", status: "completed" })], m.own));
  m.bridge.refuse("harness.models", { code: "NotFound", message: "Harness listing unavailable" });
  await act(async () => {
    await fetchModels(m.hostKey, "antigravity", true);
  });
};

test("a failed steer's retry waits while its feed catches up, and Edit still takes it back", async () => {
  const m = mount({ steers: true });
  await settle();
  const failed = await failSteer(m, "Skip the lexer");
  m.feed(catchingUp(modelOf(reading(), m.own)));
  await settle();
  // Whether its Turn still runs isn't known yet, so it offers the next Turn, disabled.
  const retry = within(failed()).getByRole("button", { name: "Send as next turn" });

  expect(retry.hasAttribute("disabled")).toBe(true);
  fireEvent.click(retry);
  await settle();

  expect(commands(m.bridge)).toEqual([
    Commands.Steer({ sessionId: child, text: "Skip the lexer" }),
  ]);
  fireEvent.click(within(failed()).getByRole("button", { name: "Edit" }));

  expect(pane(m.screen).queryByTestId("outgoing-failed")).toBeNull();
});

test("Send as next turn clicked twice before the Host answers sends one Turn, then restores a refusal", async () => {
  const m = mount({ steers: true });
  const text = "Check empty fixtures next";
  await settle();
  const failed = await failSteer(m, text);
  await turnOver(m);
  let answer: ((ok: boolean) => void) | undefined;

  m.bridge.answer(
    "dispatch",
    () =>
      new Promise((resolve) => {
        answer = (ok) =>
          resolve(
            ok
              ? { ok: true, value: { sequence: null } }
              : { ok: false, error: { code: "Conflict", message: "The session is archived" } }
          );
      })
  );
  const again = within(failed()).getByRole("button", { name: "Send as next turn" });
  fireEvent.click(again);
  fireEvent.click(again);
  await settle();

  expect(commands(m.bridge)).toEqual([
    Commands.Steer({ sessionId: child, text }),
    Commands.SendTurn({ sessionId: child, prompt: text, attachments: [], queue: true }),
  ]);
  const sending = pane(m.screen).getByTestId("outgoing");

  expect(within(sending).getByTestId("outgoing-status").textContent).toBe(SENDING_AS_TURN);
  expect(within(sending).queryByRole("button")).toBeNull();
  await act(async () => {
    answer?.(false);
    await drained();
  });

  expect(within(failed()).getByTestId("outgoing-status").textContent).toBe(
    "The session is archived"
  );
  expect(within(failed()).getByRole("button", { name: "Send as next turn" })).not.toBeNull();
});

test("a Turn its Harness started shows only its items, and a message the user sent still reads as Sent", async () => {
  const continuation = "[Background task continuation]";

  const { screen } = mount({
    working: false,
    own: modelOf(
      [
        view("c0", { prompt: "Review the parser split", status: "completed" }),
        view(
          "c1",
          {
            index: 1,
            prompt: continuation,
            status: "completed",
            trigger: TurnTrigger.cases.BackgroundTasksReported.make({ tasks: [] }),
          },
          { items: [TurnItem.cases.AssistantMessage.make({ id: "m1", text: "The lint passed" })] }
        ),
        view("c2", { index: 2, prompt: "Now the lexer", status: "completed" }),
      ],
      { ...own0(), state: "idle" }
    ),
  });

  await settle();
  const transcript = pane(screen).getByTestId("subagent-pane-transcript");

  expect(transcript.textContent).not.toContain(continuation);
  expect(within(transcript).getByText("The lint passed")).not.toBeNull();
  const sent = within(transcript).getAllByTestId("steered");

  expect(sent.map((bubble) => bubble.textContent)).toEqual(["Now the lexerSent"]);
});

test("an action checks the gate at the moment it goes: a newer feed epoch closes it", () => {
  const hostKey = "h";
  const key = sessionKey(hostKey, child);
  const live = { ...modelOf(reading(), own0()), feedEpoch: 0 };

  const state = {
    ...initialState,
    hosts: [hostView(hostKey, "connected")],
    sessions: { [key]: live },
  };

  expect(gateOpen(state, hostKey, child, 0)).toBe(true);
  // Reopened and caught up again: open, but not for an action from the epoch before.
  const next = { ...state, sessions: { [key]: { ...live, feedEpoch: 1 } } };

  expect(gateOpen(next, hostKey, child, 0)).toBe(false);
  expect(gateOpen(next, hostKey, child, 1)).toBe(true);
  expect(gateOpen({ ...state, sessions: { [key]: catchingUp(live) } }, hostKey, child, 0)).toBe(
    false
  );
});
