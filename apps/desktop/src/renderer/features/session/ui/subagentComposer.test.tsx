import { act, fireEvent, within } from "@testing-library/react";
import { forEveryCombination } from "@polaris/view-state/testing";
import { describe, expect, test } from "bun:test";
import { Commands } from "../../../commands.ts";
import { patchSessionUi, uiKey } from "../state.ts";
import { STEER_CHECKING, subagentSendMode } from "./subagentSend.ts";
import {
  at,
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
import { drained } from "../drain.testing.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";

resetAfterEach();

const steer = Commands.Steer({ sessionId: child, text: "Skip the lexer" });

/** Holds the Harness's listing until `land` answers that it steers. */
const holdListing = (bridge: ReturnType<typeof mount>["bridge"]) => {
  const landed = Promise.withResolvers<void>();

  bridge.answer("harness.models", async () => {
    await landed.promise;

    return {
      ok: true,
      value: {
        harness: "antigravity",
        models: [],
        switchesModel: true,
        backgroundsCommands: false,
        stopsSubagents: false,
        runsShellCommands: false,
        steersAttachments: true,
        access: { daybreak: "unknown", cvp: "unknown" },
        fetchedAt: at,
      },
    };
  });

  return () =>
    act(async () => {
      landed.resolve();
      await drained();
    });
};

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
    // Between its Turns nothing asks for the listing.
    const { screen, bridge, feed, own } = mount({ steers: true, working: false });

    await settle();
    const land = holdListing(bridge);
    feed(modelOf([view("c0", { status: "working" })], { ...own, state: "working" }));
    await settle();
    type(screen, "neon", "Skip the lexer");

    const enter = () =>
      fireEvent.keyDown(pane(screen).getByRole("textbox", { name: "Message neon" }), {
        key: "Enter",
      });

    enter();
    expect(pane(screen).getByTestId("subagent-composer").getAttribute("data-mode")).toBe(
      "checking"
    );
    expect(commands(bridge)).toEqual([]);

    await land();
    enter();
    await settle();
    expect(commands(bridge)).toEqual([steer]);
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

    expect(commands(bridge)).toEqual([steer, steer]);
    expect(pane(screen).queryByTestId("outgoing-failed")).toBeNull();
    expect(pane(screen).getAllByTestId("outgoing")).toHaveLength(1);
  });
});

describe("Enter in the Subagent tab's composer", () => {
  test("sends nothing while its Host is away", async () => {
    const { screen, bridge, store, hostKey } = mount({ steers: true, connection: "reconnecting" });

    const enter = () =>
      fireEvent.keyDown(pane(screen).getByRole("textbox", { name: "Message neon" }), {
        key: "Enter",
      });

    await settle();
    type(screen, "neon", "Skip the lexer");
    enter();
    expect(commands(bridge)).toEqual([]);

    const { state } = hostView(hostKey, "connected").status;

    act(() =>
      store.setState((s) => ({
        hosts: s.hosts.map((host) => ({ ...host, status: { ...host.status, state } })),
      }))
    );
    await settle();
    enter();
    await settle();
    expect(commands(bridge)).toEqual([steer]);
  });
});

describe("a failed steer's button reads the composer's mode", () => {
  test("its Turn over while its session still works: Send as next turn queues it, never a Retry that can't steer", async () => {
    const { screen, bridge, feed, own } = mount({ steers: true });

    await settle();
    bridge.refuse("dispatch", { code: "Conflict", message: "The Harness was busy" });
    type(screen, "neon", "Skip the lexer");
    fireEvent.click(pane(screen).getByRole("button", { name: "Steer" }));
    await settle();
    bridge.answerOk("dispatch", { sequence: null });
    // SessionState still says working; the Turn it steered has ended.
    feed(modelOf([view("c0", { status: "completed" })], own));
    await settle();
    const failed = pane(screen).getByTestId("outgoing-failed");

    expect(within(failed).queryByRole("button", { name: "Retry" })).toBeNull();
    fireEvent.click(within(failed).getByRole("button", { name: "Send as next turn" }));
    await settle();

    expect(commands(bridge).at(-1)).toEqual(queuedTurn("Skip the lexer"));
  });

  test("while its Harness's answer on steering is pending, the button waits and says why", async () => {
    const { screen, bridge, feed, own, hostKey } = mount({ steers: true, working: false });

    await settle();
    const land = holdListing(bridge);

    act(() =>
      patchSessionUi(uiKey(hostKey, child), () => ({
        outbox: [
          {
            id: "f1",
            kind: "steer",
            text: "Skip the lexer",
            attachments: [],
            turnId: "c0",
            baseline: 0,
            status: "failed",
            error: "The Harness was busy",
          },
        ],
      }))
    );
    feed(modelOf([view("c0", { status: "working" })], { ...own, state: "working" }));
    await settle();

    const button = within(pane(screen).getByTestId("outgoing-failed")).getByRole("button", {
      name: "Send as next turn",
    });

    expect(button.hasAttribute("disabled")).toBe(true);
    expect(button.getAttribute("title")).toBe(STEER_CHECKING);
    fireEvent.click(button);
    expect(commands(bridge)).toEqual([]);

    await land();
    fireEvent.click(
      within(pane(screen).getByTestId("outgoing-failed")).getByRole("button", { name: "Retry" })
    );
    await settle();
    expect(commands(bridge)).toEqual([steer]);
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
