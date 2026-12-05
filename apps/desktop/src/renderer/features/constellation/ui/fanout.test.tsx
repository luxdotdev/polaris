import "../../../test/dom.testing.ts";
// Loaded first, as the app does: the session feature alone enters the shell's import cycle mid-way.
import "../../../app/slots.tsx";
import { type Capability, SessionId, Subagent, SubagentId, TurnId } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { Predicate } from "effect";
import { createStore, type StoreApi } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostModel, hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { session as sessionFixture, turnWith } from "../../../store/fixtures.testing.ts";
import { asPlain, type SessionData } from "../../../store/plain.ts";
import type { SessionModel, SubagentView, TurnView } from "../../../store/sessionModel.ts";
import { type AppState, type Connection, initialState, sessionKey } from "../../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { PLAN_TEMPLATE } from "../../composer/model/constellation.ts";
import { readSessionUi, uiKey } from "../../session/state.ts";
import { SessionComposer } from "../../session/ui/SessionComposer.tsx";

afterEach(() => {
  cleanup();
  standInBridge(null);
});

let hosts = 0;

const sessionId = SessionId.make("s1");

const sub = (n: number): SubagentView => ({
  subagent: new Subagent({
    id: SubagentId.make(`a${n}`),
    sessionId,
    turnId: TurnId.make("t0"),
    parentItemId: `a${n}`,
    title: `Piece ${n}`,
    agent: "general-purpose",
    model: null,
    background: false,
    status: "completed",
    startedAt: "2026-10-01T00:00:00.000Z",
    endedAt: "2026-10-01T00:00:30.000Z",
  }),
  items: [],
  live: new Map(),
});

const turn = (subagents: number): TurnView => ({
  turn: turnWith({ id: TurnId.make("t0"), index: 0, status: "completed" }),
  items: [],
  live: new Map(),
  subagents: Array.from({ length: subagents }, (_, n) => sub(n)),
});

const idle: SessionData = { ...asPlain(sessionFixture), state: "idle" };

const modelOf = (subagents: number): SessionModel => ({
  // SAFETY: any positive sequence stands for a synchronized feed here.
  sequence: 1 as SessionModel["sequence"],
  synchronized: true,
  session: idle,
  turns: [turn(subagents)],
  pendingApprovals: [],
});

const mount = (
  model: SessionModel,
  capabilities: ReadonlyArray<Capability> = ["constellation"]
) => {
  hosts += 1;
  const hostKey = `fanout-host-${hosts}`;
  const bridge: FakeBridge = installFakeBridge();

  bridge.answerOk("harness.models", {
    harness: "claude",
    models: [],
    switchesModel: true,
    backgroundsCommands: false,
    stopsSubagents: false,
    runsShellCommands: false,
    steersAttachments: false,
    access: { daybreak: "unknown", cvp: "unknown" },
    fetchedAt: "2026-11-09T00:00:00.000Z",
  });
  const view = hostView(hostKey);

  const store: StoreApi<AppState> = createStore<AppState>(() => ({
    ...initialState,
    hosts: [{ ...view, status: { ...view.status, capabilities } }],
    hostModels: { [hostKey]: hostModel([{ id: "w1", sessions: [{ id: "s1", state: "idle" }] }]) },
    sessions: { [sessionKey(hostKey, sessionId)]: model },
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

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
          uiKey={uiKey(hostKey, sessionId)}
          harness="claude"
          session={idle}
          model={model}
          branch={undefined}
          outbox={outbox}
        />
      </TooltipProvider>
    </AppProvider>
  );

  return { screen, bridge, key: uiKey(hostKey, sessionId) };
};

const settle = () => act(async () => await Bun.sleep(5));

/** The text of each Turn the composer started. */
const turnPrompts = (bridge: FakeBridge) =>
  bridge
    .sent("dispatch")
    .flatMap(({ command }) => (Predicate.isTagged(command, "SendTurn") ? [command.prompt] : []));

describe("the fan-out suggestion (ENG-1138)", () => {
  test("a Turn with three subagents offers a constellation; Plan puts /constellation in the draft", async () => {
    const { screen, bridge, key } = mount(modelOf(3));
    await settle();

    const row = screen.getByTestId("notice-fanout");
    expect(row.textContent).toContain("3 subagents in this turn");

    fireEvent.click(screen.getByTestId("fanout-plan"));
    await settle();
    expect(readSessionUi(key).draft).toBe("/constellation ");
    expect(screen.queryByTestId("notice-fanout")).toBeNull();

    fireEvent.keyDown(screen.getByTestId("composer-input"), { key: "Enter" });
    await settle();
    expect(turnPrompts(bridge)).toEqual([PLAN_TEMPLATE.replace("\n\n$ARGUMENTS", "")]);
  });

  test("two subagents, a closed suggestion, or a Host without constellations show none", async () => {
    const two = mount(modelOf(2));
    await settle();
    expect(two.screen.queryByTestId("notice-fanout")).toBeNull();
    cleanup();

    const closed = mount(modelOf(4));
    await settle();
    fireEvent.click(closed.screen.getByRole("button", { name: "Close" }));
    await settle();
    expect(closed.screen.queryByTestId("notice-fanout")).toBeNull();
    cleanup();

    const none = mount(modelOf(4), []);
    await settle();
    expect(none.screen.queryByTestId("notice-fanout")).toBeNull();
  });
});
