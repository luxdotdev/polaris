import "../../../../test/dom.testing.ts";
import { SessionId, TurnItem } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../../routes/commands.ts";
import { createNavigation } from "../../../../routes/navigation.ts";
import { AppProvider } from "../../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../../store/store.ts";
import { polarisToolView } from "../../model/polarisTools/index.ts";
import { PolarisTool, SessionTargetContext } from "./index.tsx";

afterEach(cleanup);

test("a started Task's long id gets a lane it fits, the same for every Task (ENG-1735)", () => {
  const view = polarisToolView(
    TurnItem.cases.ToolCall.make({
      id: "d1",
      name: "mcp__polaris__dispatch",
      input: { tasks: [{ taskId: "AGENTAPP" }, { taskId: "B1" }] },
      output: "",
      status: "completed",
    })
  );

  if (view === null) throw new Error("dispatch is a Polaris tool");

  const store = createStore<AppState>(() => initialState);

  const screen = render(
    <AppProvider
      value={{
        connection: {
          store,
          openSession: () => () => undefined,
          setDensity: () => undefined,
          setAppearance: () => undefined,
        },
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <TooltipProvider>
        <SessionTargetContext.Provider
          value={{ hostKey: "local", sessionId: SessionId.make("s-lead") }}
        >
          <PolarisTool id="d1" view={view} hue="claude" />
        </SessionTargetContext.Provider>
      </TooltipProvider>
    </AppProvider>
  );

  fireEvent.click(screen.getByRole("button", { name: /Started 2 tasks/ }));

  const lanes = ["AGENTAPP", "B1"].map((id) =>
    screen.getByTitle(id).closest<HTMLElement>("[style]")?.style.getPropertyValue("--id-lane")
  );

  expect(lanes).toEqual(["8ch", "8ch"]);
});
