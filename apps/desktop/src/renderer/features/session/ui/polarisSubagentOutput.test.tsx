import "../../../test/dom.testing.ts";
// Loaded first, as the app does: SessionOutput alone enters the shell's import cycle mid-way.
import "../../../app/slots.tsx";
import {
  ModelId,
  SessionId,
  Subagent,
  SubagentId,
  SubagentSource,
  TurnId,
  TurnItem,
} from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { Commands } from "../../../commands.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostModel, hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { session as sessionFixture, turnWith } from "../../../store/fixtures.testing.ts";
import { asPlain, type SessionData } from "../../../store/plain.ts";
import type { SessionModel, TurnView } from "../../../store/sessionModel.ts";
import { type AppState, type Connection, initialState, sessionKey } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { openSubagent } from "../output/actions.ts";
import { setOutputOpen, useOutputOpen } from "../output/open.ts";
import { uiKey } from "../state.ts";
import { SessionOutput } from "./SessionOutput.tsx";

afterEach(() => {
  cleanup();
  standInBridge(null);
});

const parent = SessionId.make("s1");

const child = SessionId.make("s-neon");

const at = "2026-12-09T10:00:00.000Z";

const neon = new Subagent({
  id: SubagentId.make("sub-neon"),
  sessionId: parent,
  turnId: TurnId.make("t0"),
  source: SubagentSource.cases.Polaris.make({
    sessionId: child,
    name: "neon",
    harness: "antigravity",
  }),
  parentItemId: null,
  title: "Review the parser split",
  agent: null,
  model: ModelId.make("gemini-4-neon-medium"),
  background: true,
  status: "working",
  startedAt: at,
  endedAt: null,
});

const view = (
  id: string,
  patch: Parameters<typeof turnWith>[0],
  extra: Partial<TurnView> = {}
) => ({
  turn: turnWith({ id: TurnId.make(id), startedAt: at, ...patch }),
  items: [],
  live: new Map(),
  subagents: [],
  ...extra,
});

const modelOf = (turns: ReadonlyArray<TurnView>, session: SessionData): SessionModel => ({
  // SAFETY: any positive sequence stands for a synchronized feed here.
  sequence: 1 as SessionModel["sequence"],
  synchronized: true,
  session,
  turns,
  pendingApprovals: [],
});

const Output = ({ hostKey }: { readonly hostKey: string }) =>
  useOutputOpen(uiKey(hostKey, parent)) ? (
    <SessionOutput hostKey={hostKey} sessionId={parent} />
  ) : null;

const mount = () => {
  const hostKey = "polaris-subagent-host";
  const bridge = installFakeBridge();
  bridge.refuse("git.diff", { code: "NotFound", message: "No checkpoint" });
  const host = hostView(hostKey);
  const idle: SessionData = { ...asPlain(sessionFixture), id: parent, state: "idle" };
  const working: SessionData = { ...asPlain(sessionFixture), id: child, state: "working" };

  const parentTurns = [
    view(
      "t0",
      { status: "completed" },
      { subagents: [{ subagent: neon, items: [], live: new Map() }] }
    ),
  ];

  const childTurns = [
    view(
      "c0",
      { prompt: "Review the parser split", status: "working" },
      {
        items: [TurnItem.cases.AssistantMessage.make({ id: "m0", text: "Reading parser.ts" })],
      }
    ),
  ];

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [{ ...host, status: { ...host.status, capabilities: ["session.subagents"] } }],
    hostModels: { [hostKey]: hostModel([{ id: "w1", sessions: [{ id: "s1", state: "idle" }] }]) },
    sessions: {
      [sessionKey(hostKey, parent)]: modelOf(parentTurns, idle),
      [sessionKey(hostKey, child)]: modelOf(childTurns, working),
    },
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const screen = render(
    <AppProvider
      value={{
        connection,
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <TooltipProvider>
        <Output hostKey={hostKey} />
      </TooltipProvider>
    </AppProvider>
  );

  act(() => {
    setOutputOpen(uiKey(hostKey, parent), true);
    openSubagent({ hostKey, workspaceId: "w1" }, parent, neon.id);
  });

  return { screen, bridge };
};

const commands = (bridge: ReturnType<typeof installFakeBridge>) =>
  bridge.sent("dispatch").map((d) => d.command);

test("a Polaris Subagent's tab shows its name, model and Harness, and its own transcript", () => {
  const { screen } = mount();
  const pane = screen.getByTestId("subagent-pane");

  expect(within(pane).getByText("neon")).not.toBeNull();
  expect(within(pane).getByTestId("subagent-byline").textContent).toBe(
    "gemini-4-neon-medium · Antigravity CLI"
  );
  expect(within(pane).getByText("Reading parser.ts")).not.toBeNull();
});

test("its composer messages its own session, and Stop interrupts that session's Turn", async () => {
  const { screen, bridge } = mount();
  const pane = screen.getByTestId("subagent-pane");

  fireEvent.change(within(pane).getByRole("textbox", { name: "Message neon" }), {
    target: { value: "Check the error paths too" },
  });
  await act(async () => {
    fireEvent.click(within(pane).getByRole("button", { name: "Send" }));
    await Bun.sleep(5);
  });
  fireEvent.click(within(pane).getByRole("button", { name: "Stop neon" }));
  await act(async () => {
    await Bun.sleep(5);
  });

  expect(commands(bridge)).toEqual([
    Commands.SendTurn({ sessionId: child, prompt: "Check the error paths too", attachments: [] }),
    Commands.Interrupt({ sessionId: child }),
  ]);
});
