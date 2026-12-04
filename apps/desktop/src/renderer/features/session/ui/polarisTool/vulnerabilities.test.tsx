import "../../../../test/dom.testing.ts";
import {
  SweepId,
  TurnItem,
  VULNERABILITY_VIEW_META,
  VulnerabilityId,
  VulnerabilityToolView,
} from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { Schema } from "effect";
import { createStore } from "zustand/vanilla";
import { DATA_AT, DATA_WORKSPACE_ID, dataHostModel } from "../../../data/preview/scene.ts";
import { createCommandRegistry } from "../../../../routes/commands.ts";
import { createNavigation, type SessionTarget } from "../../../../routes/navigation.ts";
import { vulnerabilitiesRoute } from "../../../../routes/vulnerabilities.ts";
import { AppProvider } from "../../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../../store/store.ts";
import type { ToolInput } from "../../model/items.ts";
import { polarisToolView, type ToolCallItem } from "../../model/polarisTools/index.ts";
import { PolarisTool, SessionTargetContext } from "./index.tsx";

afterEach(() => {
  cleanup();
  vulnerabilitiesRoute.setState({ intent: null });
});

const View = VulnerabilityToolView.cases;

const V4 = {
  id: VulnerabilityId.make("V-4"),
  title: "Impersonation without an admin role",
  severity: "critical",
  evidence: "proved",
  status: "open",
  where: "api POST /admin/impersonate",
} as const;

const toolCall = (id: string, name: string, input: ToolInput, view: VulnerabilityToolView) =>
  TurnItem.cases.ToolCall.make({
    id,
    name: `mcp__polaris__${name}`,
    input,
    output: {
      content: [{ type: "text", text: "Done.\nNext: Continue." }],
      _meta: { [VULNERABILITY_VIEW_META]: Schema.encodeSync(VulnerabilityToolView)(view) },
    },
    status: "completed",
  });

const started = toolCall(
  "v1",
  "sweep_start",
  { scope: "sign-in and sessions" },
  View.SweepStarted.make({
    sweep: {
      id: SweepId.make("S-3"),
      scope: "sign-in and sessions",
      harness: "claude",
      model: "claude-opus-5-5",
      finished: false,
      found: 0,
      noLongerFound: 0,
      fixed: 0,
    },
    open: [V4],
    openTotal: 1,
  })
);

const recorded = toolCall(
  "v2",
  "vulnerability_record",
  { title: V4.title, severity: "critical" },
  View.Recorded.make({ vulnerability: V4, standing: "new", firstFoundBy: null })
);

/** The row in the session `DATA_AT` names, whose Workspace the data scene knows. */
const mount = (item: ToolCallItem) => {
  const store = createStore<AppState>(() => ({
    ...initialState,
    hostModels: { [DATA_AT.hostKey]: dataHostModel() },
  }));

  const navigation = createNavigation({ app: store, storage: null });
  const opened: Array<SessionTarget> = [];
  const modes: Array<string> = [];

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const view = polarisToolView(item);

  if (view === null) throw new Error("a Polaris tool");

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
        <SessionTargetContext.Provider value={DATA_AT}>
          <PolarisTool id={item.id} view={view} hue="claude" />
        </SessionTargetContext.Provider>
      </TooltipProvider>
    </AppProvider>
  );

  return { screen, opened, modes };
};

test("a Sweep's records show their Severity as badges; its foot opens the session's Workspace's list", () => {
  const { screen, opened, modes } = mount(started);

  fireEvent.click(screen.getByRole("button", { name: /Started sweep/ }));

  const row = screen.container.querySelector('[data-vulnerability="V-4"]');

  expect(row?.querySelector('[data-slot="severity-badge"]')?.getAttribute("data-severity")).toBe(
    "critical"
  );
  expect(row?.textContent).toContain("Impersonation without an admin role");

  fireEvent.click(screen.getByRole("button", { name: "Open in Vulnerabilities" }));

  expect(opened).toEqual([DATA_AT]);
  expect(modes).toEqual(["vulnerabilities"]);
  expect(vulnerabilitiesRoute.getState().intent).toEqual({
    view: "vulnerabilities",
    hostKey: DATA_AT.hostKey,
    workspaceId: DATA_WORKSPACE_ID,
    vulnerabilityId: null,
  });
});

test("a recorded Vulnerability's foot opens the Vulnerabilities view at that record", () => {
  const { screen } = mount(recorded);

  fireEvent.click(screen.getByRole("button", { name: /Recorded V-4/ }));
  fireEvent.click(screen.getByRole("button", { name: "Open in Vulnerabilities" }));

  expect(vulnerabilitiesRoute.getState().intent).toEqual({
    view: "vulnerabilities",
    hostKey: DATA_AT.hostKey,
    workspaceId: DATA_WORKSPACE_ID,
    vulnerabilityId: VulnerabilityId.make("V-4"),
  });
});
