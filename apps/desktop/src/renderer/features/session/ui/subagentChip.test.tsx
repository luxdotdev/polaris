import "../../../test/dom.testing.ts";
// Loaded first, as the app does: the session feature alone enters the shell's import cycle mid-way.
import "../../../app/slots.tsx";
import { SessionId, Subagent, SubagentId, TurnId, TurnItem } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { createStore, type StoreApi } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostModel, hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { session as sessionFixture, turnWith } from "../../../store/fixtures.testing.ts";
import { asPlain, type SessionData } from "../../../store/plain.ts";
import type { SessionModel, SubagentView, TurnView } from "../../../store/sessionModel.ts";
import { type AppState, type Connection, initialState, sessionKey } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { setOutputOpen, useOutputOpen } from "../output/open.ts";
import { patchSessionUi, readSessionUi, uiKey } from "../state.ts";
import { SessionComposer } from "./SessionComposer.tsx";
import { SessionOutput } from "./SessionOutput.tsx";

afterEach(() => {
  cleanup();
  standInBridge(null);
});

const sessionId = SessionId.make("s1");

const at = "2026-10-01T00:00:00.000Z";

const sub = (id: string, title: string, status: "working" | "completed"): SubagentView => ({
  subagent: new Subagent({
    id: SubagentId.make(id),
    sessionId,
    turnId: TurnId.make("t1"),
    parentItemId: id,
    title,
    agent: "Explore",
    model: null,
    background: true,
    status,
    startedAt: at,
    endedAt: status === "working" ? null : "2026-10-01T00:00:30.000Z",
  }),
  items: [TurnItem.cases.AssistantMessage.make({ id: `m-${id}`, text: `Notes from ${id}` })],
  live: new Map(),
});

const turn: TurnView = {
  turn: turnWith({ id: TurnId.make("t1"), index: 0, status: "completed" }),
  items: [],
  live: new Map(),
  subagents: [
    sub("b-write", "Write the regression test", "working"),
    sub("c-read", "Read the protocol docs", "working"),
  ],
};

const idle: SessionData = { ...asPlain(sessionFixture), state: "idle" };

const model: SessionModel = {
  // SAFETY: any positive sequence stands for a synchronized feed here.
  sequence: 1 as SessionModel["sequence"],
  synchronized: true,
  session: idle,
  turns: [turn],
  pendingApprovals: [],
};

const Output = ({ hostKey }: { readonly hostKey: string }) =>
  useOutputOpen(uiKey(hostKey, sessionId)) ? (
    <SessionOutput hostKey={hostKey} sessionId={sessionId} />
  ) : null;

let hosts = 0;

/** The real composer over the real Output, with `draft` already typed. */
const mount = (draft: string) => {
  hosts += 1;
  const hostKey = `subagent-chip-host-${hosts}`;
  const key = uiKey(hostKey, sessionId);

  const bridge = installFakeBridge();

  bridge.refuse("git.diff", { code: "NotFound", message: "No checkpoint" });
  bridge.answerOk("harness.models", {
    harness: "claude",
    models: [],
    switchesModel: true,
    backgroundsCommands: false,
    runsShellCommands: false,
    steersAttachments: false,
    stopsSubagents: true,
    access: { daybreak: "unknown", cvp: "unknown" },
    fetchedAt: at,
  });
  const view = hostView(hostKey);

  const store: StoreApi<AppState> = createStore<AppState>(() => ({
    ...initialState,
    hosts: [{ ...view, status: { ...view.status, capabilities: ["session.subagents"] } }],
    hostModels: { [hostKey]: hostModel([{ id: "w1", sessions: [{ id: "s1", state: "idle" }] }]) },
    sessions: { [sessionKey(hostKey, sessionId)]: model },
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  patchSessionUi(key, () => ({ draft }));
  const outbox = { steer: () => {}, queue: () => {}, retry: () => {}, edit: () => {} };

  const screen = render(
    <AppProvider
      value={{
        connection,
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <TooltipProvider>
        <SessionComposer
          hostKey={hostKey}
          uiKey={key}
          harness="claude"
          session={idle}
          model={model}
          branch={undefined}
          outbox={outbox}
        />
        <Output hostKey={hostKey} />
      </TooltipProvider>
    </AppProvider>
  );

  return { screen, key };
};

const settle = () => act(async () => await Bun.sleep(5));

const chip = (screen: ReturnType<typeof render>) =>
  within(screen.getByTestId("composer-subagents")).getByRole("button", { name: "2 subagents" });

const press = (screen: ReturnType<typeof render>, k: string) =>
  fireEvent.keyDown(screen.getByTestId("subagent-picker"), { key: k });

const paneTitle = (screen: ReturnType<typeof render>) =>
  within(screen.getByTestId("subagent-pane")).getByText(/Write the regression|Read the protocol/)
    .textContent;

test.each([
  ["an empty composer", ""],
  ["a draft", "half a thought about the store"],
])(
  "with %s, the Subagents chip opens ↓'s live list: keys preview in Output, esc puts it back, the draft stays (ENG-1248)",
  async (_, draft) => {
    const { screen, key } = mount(draft);

    expect(screen.queryByTestId("session-output")).toBeNull();
    fireEvent.click(chip(screen));
    expect(screen.queryByTestId("subagents-popover")).toBeNull();
    expect(paneTitle(screen)).toBe("Write the regression test");
    expect(screen.getByTestId("subagent-tab-mode").textContent).toBe("preview");

    press(screen, "ArrowDown");
    expect(paneTitle(screen)).toBe("Read the protocol docs");

    press(screen, "Escape");
    await settle();
    expect(screen.queryByTestId("subagent-picker")).toBeNull();
    expect(screen.queryByTestId("session-output")).toBeNull();
    expect(readSessionUi(key).draft).toBe(draft);
  }
);

test("from the chip, ↵ keeps the highlighted subagent as Output's Subagent tab (ENG-1248)", async () => {
  const { screen, key } = mount("keep this draft");

  act(() => setOutputOpen(key, true));
  await settle();
  fireEvent.click(chip(screen));
  press(screen, "2");
  press(screen, "Enter");

  expect(screen.queryByTestId("subagent-picker")).toBeNull();
  expect(paneTitle(screen)).toBe("Read the protocol docs");
  expect(screen.queryByTestId("subagent-tab-mode")).toBeNull();
  expect(readSessionUi(key).draft).toBe("keep this draft");
});

test("from the chip, clicking a row keeps that subagent; ⇥ then ↵ keeps it following (ENG-1248)", () => {
  const first = mount("x");

  fireEvent.click(chip(first.screen));
  const rows = first.screen.getAllByTestId("subagent-option");
  fireEvent.mouseDown(rows[1]!);
  expect(first.screen.queryByTestId("subagent-picker")).toBeNull();
  expect(paneTitle(first.screen)).toBe("Read the protocol docs");
  expect(first.screen.queryByTestId("subagent-tab-mode")).toBeNull();
  cleanup();

  const second = mount("y");

  fireEvent.click(chip(second.screen));
  press(second.screen, "Tab");
  press(second.screen, "Enter");
  expect(second.screen.getByTestId("subagent-tab-mode").textContent).toBe("following");
});
