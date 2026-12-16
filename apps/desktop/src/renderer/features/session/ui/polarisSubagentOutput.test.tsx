import { emptySessionModel } from "../../../store/sessionModel.ts";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { expect, test } from "bun:test";
import { TurnId, TurnItem, TurnTrigger } from "@polaris/protocol";
import { Commands } from "../../../commands.ts";
import { asPlain } from "../../../store/plain.ts";
import { fetchModels } from "../../harness/listings.ts";
import { CATCHING_UP } from "./subagentGate.ts";
import {
  at,
  child,
  commands,
  draftOf,
  holdDispatch,
  modelOf,
  mount,
  neon,
  opus,
  own0,
  pane,
  queued,
  resetAfterEach,
  settle,
  steerTurn,
  type,
  view,
} from "./polarisSubagentOutput.testing.tsx";

resetAfterEach();

test("a Polaris Subagent's tab shows its name, model and Harness, and its own transcript", () => {
  const { screen } = mount();

  expect(pane(screen).getByText("neon")).not.toBeNull();
  expect(pane(screen).getByTestId("subagent-byline").textContent).toBe(
    "gemini-4-neon-medium · Antigravity CLI"
  );
  expect(pane(screen).getByText("Reading parser.ts")).not.toBeNull();
});

test("between its Turns, Send sends it a Turn", async () => {
  const { screen, bridge } = mount({ working: false });
  type(screen, "neon", "Check the error paths too");
  await act(async () => {
    fireEvent.click(pane(screen).getByRole("button", { name: "Send" }));
    await Bun.sleep(5);
  });

  expect(commands(bridge)).toEqual([
    Commands.SendTurn({ sessionId: child, prompt: "Check the error paths too", attachments: [] }),
  ]);
});

test("while it works on a Harness that can't steer, the composer says it queues, and Stop interrupts", async () => {
  const { screen, bridge } = mount();
  await settle();
  const field = pane(screen).getByRole("textbox", { name: "Message neon" });

  expect(field.getAttribute("placeholder")).toBe("Queue a message for neon after this turn");
  type(screen, "neon", "Check the error paths too");
  expect(pane(screen).getByRole("button", { name: "Queue" })).not.toBeNull();
  fireEvent.keyDown(field, { key: "Enter" });
  await settle();
  fireEvent.click(pane(screen).getByRole("button", { name: "Stop neon" }));
  await settle();

  expect(commands(bridge)).toEqual([
    Commands.SendTurn({
      sessionId: child,
      prompt: "Check the error paths too",
      attachments: [],
      queue: true,
    }),
    Commands.Interrupt({ sessionId: child }),
  ]);
});

test("while it works on a Harness that steers, the composer steers its Turn", async () => {
  const { screen, bridge } = mount({ steers: true });
  await settle();
  type(screen, "neon", "Skip the lexer");
  await act(async () => {
    fireEvent.click(pane(screen).getByRole("button", { name: "Steer" }));
    await Bun.sleep(5);
  });

  expect(commands(bridge)).toEqual([Commands.Steer({ sessionId: child, text: "Skip the lexer" })]);
});

test("each Subagent keeps its own draft: switching in the roster never carries one over", async () => {
  const { screen, show } = mount();
  await settle();
  type(screen, "neon", "For neon only");
  show(opus);

  expect(draftOf(screen, "opus")).toBe("");
  type(screen, "opus", "For opus");
  show(neon);

  expect(draftOf(screen, "neon")).toBe("For neon only");
});

test("a slow acknowledgement never clears a draft edited since it was sent", async () => {
  const { screen, bridge } = mount({ working: false });
  const land = holdDispatch(bridge);
  type(screen, "neon", "Check tests");
  fireEvent.click(pane(screen).getByRole("button", { name: "Send" }));
  await settle();
  type(screen, "neon", "Check tests and lint");
  await land();

  expect(draftOf(screen, "neon")).toBe("Check tests and lint");
});

test("an acknowledgement clears the draft it sent, left as it was", async () => {
  const { screen, bridge } = mount({ working: false });
  const land = holdDispatch(bridge);
  type(screen, "neon", "Check tests");
  fireEvent.click(pane(screen).getByRole("button", { name: "Send" }));
  await settle();

  expect(draftOf(screen, "neon")).toBe("Check tests");
  await land();

  expect(draftOf(screen, "neon")).toBe("");
});

test("after Stop, its queued follow-up shows paused, with Resume and Cancel", async () => {
  const stopped = [
    view(
      "c0",
      { prompt: "Review the parser split", status: "interrupted" },
      { items: [TurnItem.cases.AssistantMessage.make({ id: "m0", text: "Reading parser.ts" })] }
    ),
  ];

  const { screen, bridge } = mount({
    working: false,
    own: {
      ...modelOf(stopped, { ...own0(), state: "idle" }),
      queuedTurns: [asPlain(queued("q1", "Then check the lexer"))],
    },
  });

  await settle();

  expect(pane(screen).getByTestId("queue-paused").textContent).toContain("Queue paused · 1 turn");
  expect(pane(screen).getByTestId("queued-turn").textContent).toContain("Then check the lexer");
  fireEvent.click(pane(screen).getByTestId("queue-resume"));
  fireEvent.click(pane(screen).getByTestId("queued-turn-cancel"));
  await settle();

  expect(commands(bridge)).toEqual([
    Commands.ResumeQueue({ sessionId: child }),
    Commands.CancelQueuedTurn({ sessionId: child, turnId: TurnId.make("q1") }),
  ]);
});

test("a steer shows Steering… at once, then lands in its Turn as the user's own bubble", async () => {
  const { screen, feed, own } = mount({ steers: true });
  await settle();
  type(screen, "neon", "Skip the lexer");
  fireEvent.click(pane(screen).getByRole("button", { name: "Steer" }));

  expect(draftOf(screen, "neon")).toBe("");
  expect(pane(screen).getByTestId("outgoing").textContent).toContain("Skip the lexer");
  expect(pane(screen).getByTestId("outgoing-status").textContent).toBe("Steering…");
  await settle();
  feed(
    modelOf(
      steerTurn([
        TurnItem.cases.AssistantMessage.make({ id: "m0", text: "Reading parser.ts" }),
        TurnItem.cases.UserMessage.make({ id: "u1", text: "Skip the lexer", startedAt: at }),
      ]),
      own
    )
  );
  await settle();

  expect(pane(screen).queryByTestId("outgoing")).toBeNull();
  expect(pane(screen).getByTestId("steered").textContent).toContain("Skip the lexer");
  expect(pane(screen).getByTestId("steered").textContent).toContain("Steered this turn");
});

test("a steer the Daemon refuses stays, with the reason, Edit and Retry", async () => {
  const { screen, bridge } = mount({ steers: true });
  await settle();
  bridge.refuse("dispatch", { code: "Conflict", message: "The turn already ended" });
  type(screen, "neon", "Skip the lexer");
  fireEvent.click(pane(screen).getByRole("button", { name: "Steer" }));
  await settle();

  const failed = pane(screen).getByTestId("outgoing-failed");

  expect(failed.textContent).toContain("Skip the lexer");
  expect(within(failed).getByRole("button", { name: "Retry" })).not.toBeNull();
  fireEvent.click(within(failed).getByRole("button", { name: "Edit" }));

  expect(pane(screen).queryByTestId("outgoing-failed")).toBeNull();
  expect(draftOf(screen, "neon")).toBe("Skip the lexer");
});

test("Send as next turn requests a queue after a failed steer and a Harness-started Turn", async () => {
  const { screen, bridge, feed, hostKey, own } = mount({ steers: true });
  const text = "Check empty fixtures next";
  await settle();
  bridge.refuse("dispatch", { code: "Conflict", message: "The turn already ended" });
  type(screen, "neon", text);
  fireEvent.click(pane(screen).getByRole("button", { name: "Steer" }));
  await settle();

  feed(
    modelOf(
      [
        view("c0", { status: "completed" }),
        view("c1", {
          status: "working",
          trigger: TurnTrigger.cases.BackgroundTasksReported.make({ tasks: [] }),
        }),
      ],
      own
    )
  );
  // A refreshed listing that no longer steers; a failed refresh would keep the old one (06-11).
  bridge.answerOk("harness.models", {
    harness: "antigravity",
    models: [],
    switchesModel: true,
    backgroundsCommands: false,
    stopsSubagents: false,
    runsShellCommands: false,
    steersAttachments: false,
    access: { daybreak: "unknown", cvp: "unknown" },
    fetchedAt: "2026-12-11T00:00:00.000Z",
  });
  await act(async () => {
    await fetchModels(hostKey, "antigravity", true);
  });
  bridge.answerOk("dispatch", { sequence: null });
  fireEvent.click(pane(screen).getByRole("button", { name: "Send as next turn" }));
  await settle();

  expect(commands(bridge)).toEqual([
    Commands.Steer({ sessionId: child, text }),
    Commands.SendTurn({ sessionId: child, prompt: text, attachments: [], queue: true }),
  ]);
});

test("its cached output catches up before it reads as live: stilled, dimmed, and nothing sends", async () => {
  const cached = {
    ...modelOf(
      steerTurn([TurnItem.cases.AssistantMessage.make({ id: "m0", text: "Reading parser.ts" })]),
      { ...own0(), state: "working" as const }
    ),
    synchronized: false,
  };

  const { screen, bridge } = mount({ steers: true, own: cached });
  await settle();
  const transcript = pane(screen).getByTestId("subagent-pane-transcript");

  expect(transcript.getAttribute("data-feed")).toBe("stale");
  expect(transcript.className).toContain("opacity-(--opacity-dimmed)");
  expect(within(transcript).getByText("Reading parser.ts")).not.toBeNull();
  expect(pane(screen).getByTestId("subagent-status").textContent).toBe(CATCHING_UP);
  expect(
    screen.getByTestId("output-tab-subagent").querySelector("[data-working], [data-moving]")
  ).toBeNull();
  expect(
    screen.getByTestId("subagent-pane").querySelector("[data-working], [data-moving]")
  ).toBeNull();
  type(screen, "neon", "Hello");

  expect(pane(screen).getByTestId("subagent-composer").getAttribute("data-mode")).toBe("away");
  expect(pane(screen).getByRole("button", { name: "Send" }).hasAttribute("disabled")).toBe(true);
  expect(commands(bridge)).toEqual([]);
});

test("while its Host is away the tab's moon stands still too", async () => {
  const { screen } = mount({ connection: "reconnecting" });
  await settle();

  expect(
    screen.getByTestId("output-tab-subagent").querySelector("[data-working], [data-moving]")
  ).toBeNull();
});

test("before its feed's Snapshot lands it says so, and a synchronized empty feed says nothing yet", async () => {
  const loading = mount({ own: emptySessionModel });

  expect(pane(loading.screen).getByTestId("subagent-feed-note").textContent).toBe(
    "Loading its transcript"
  );
  cleanup();
  const empty = mount({ own: { ...emptySessionModel, synchronized: true } });

  expect(pane(empty.screen).getByTestId("subagent-feed-note").textContent).toBe("Nothing yet");
  await settle();
});

test("while its Host is away the output stays, dimmed and stilled, and Stop and the composer wait", async () => {
  const { screen, bridge } = mount({ connection: "reconnecting" });
  await settle();
  const away = (text: string) => text.startsWith("Reconnecting to polaris-subagent-host-");
  const transcript = pane(screen).getByTestId("subagent-pane-transcript");

  expect(transcript.getAttribute("data-feed")).toBe("away");
  expect(transcript.className).toContain("opacity-(--opacity-dimmed)");
  expect(within(transcript).getByText("Reading parser.ts")).not.toBeNull();
  expect(away(pane(screen).getByTestId("subagent-status").textContent ?? "")).toBe(true);
  expect(
    screen.getByTestId("subagent-pane").querySelector("[data-working], [data-moving]")
  ).toBeNull();
  expect(pane(screen).queryByTestId("subagent-stop")).toBeNull();

  const stop = pane(screen).getByTestId("subagent-stop-unable");

  expect(away(stop.getAttribute("aria-label")?.replace("Stop neon: ", "") ?? "")).toBe(true);
  fireEvent.click(stop);
  type(screen, "neon", "Hello");

  expect(pane(screen).getByRole("button", { name: "Send" }).hasAttribute("disabled")).toBe(true);
  expect(commands(bridge)).toEqual([]);
});
