import "../../../test/dom.testing.ts";
// The app loads its slots first; the editor reaches them through a cycle.
import "../../../app/slots.tsx";
import { SessionId, TurnId } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { Commands } from "../../../commands.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation, disposeNavigations } from "../../../routes/navigation.testing.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { AgentStrip } from "./AgentStrip.tsx";

afterEach(() => {
  cleanup();
  disposeNavigations();
  standInBridge(null);
});

test("the editor strip's Stop names the Turn it shows (ENG-1760)", () => {
  const bridge = installFakeBridge();
  const store = createStore<AppState>(() => initialState);

  const connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const edit = {
    sessionId: SessionId.make("s1"),
    title: "Fix overdue totals",
    harness: "claude",
    turnId: TurnId.make("turn-24"),
    turnNumber: 24,
    turnStartedAt: "2026-12-05T10:00:00.000Z",
    lastChangeAt: null,
    live: true,
  } as const;

  const screen = render(
    <AppProvider
      value={{
        connection,
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <TooltipProvider>
        <AgentStrip hostKey="local" edit={edit} />
      </TooltipProvider>
    </AppProvider>
  );

  fireEvent.click(screen.getByTestId("agent-stop"));

  expect(bridge.sent("dispatch").map(({ command }) => command)).toEqual([
    Commands.Interrupt({ sessionId: edit.sessionId, turnId: edit.turnId }),
  ]);
});
