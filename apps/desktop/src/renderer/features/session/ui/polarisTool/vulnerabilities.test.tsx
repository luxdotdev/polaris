import "../../../../test/dom.testing.ts";
import { SessionId, TurnItem } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../../routes/commands.ts";
import { createNavigation, type SessionTarget } from "../../../../routes/navigation.ts";
import { AppProvider } from "../../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../../store/store.ts";
import { polarisToolView } from "../../model/polarisTools/index.ts";
import { PolarisTool, SessionTargetContext } from "./index.tsx";

afterEach(cleanup);

const started = TurnItem.cases.ToolCall.make({
  id: "v1",
  name: "mcp__polaris__sweep_start",
  input: { scope: "sign-in and sessions" },
  output: [
    "Sweep S-3 started on sign-in and sessions (claude · claude-opus-5-5).",
    "Open Vulnerabilities in this workspace (1); re-check the ones in your scope:",
    "V-4 · Critical · Proved · Open · api POST /admin/impersonate · Impersonation without an admin role",
    "Next: Record each flaw with vulnerability_record.",
  ].join("\n"),
  status: "completed",
});

test("a Sweep's records show their Severity as badges, and the foot opens the Vulnerabilities view on the row's session", () => {
  const store = createStore<AppState>(() => initialState);
  const navigation = createNavigation({ app: store, storage: null });
  const opened: Array<SessionTarget> = [];
  const modes: Array<string> = [];

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const view = polarisToolView(started);

  if (view === null) throw new Error("sweep_start is a Polaris tool");

  const screen = render(
    <AppProvider
      value={{
        connection,
        navigation: {
          ...navigation,
          actions: {
            ...navigation.actions,
            selectSession: (t) => opened.push(t),
            setMode: (mode) => modes.push(mode),
          },
        },
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <TooltipProvider>
        <SessionTargetContext.Provider value={{ hostKey: "pi", sessionId: SessionId.make("s-1") }}>
          <PolarisTool id="v1" view={view} hue="claude" />
        </SessionTargetContext.Provider>
      </TooltipProvider>
    </AppProvider>
  );

  fireEvent.click(screen.getByRole("button", { name: /Started sweep/ }));

  const row = screen.container.querySelector('[data-vulnerability="V-4"]');

  expect(row?.querySelector('[data-slot="severity-badge"]')?.getAttribute("data-severity")).toBe(
    "critical"
  );
  expect(row?.textContent).toContain("Impersonation without an admin role");

  fireEvent.click(screen.getByRole("button", { name: "Open in Vulnerabilities" }));

  expect(opened).toEqual([{ hostKey: "pi", sessionId: SessionId.make("s-1") }]);
  expect(modes).toEqual(["vulnerabilities"]);
});
