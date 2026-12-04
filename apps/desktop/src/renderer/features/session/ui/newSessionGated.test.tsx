import "../../../test/dom.testing.ts";
import { WorkspaceId } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostModel, hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import type { DaybreakAccess } from "@polaris/protocol";
import { settingsStore } from "../../settings/index.ts";
import { NewSessionPage } from "./NewSessionPage.tsx";

afterEach(() => {
  cleanup();
  standInBridge(null);
  settingsStore.setState({ sessionDefaults: {} });
});

const model = (id: string, name: string, isDefault: boolean, gated: boolean) => ({
  id,
  name,
  description: null,
  efforts: ["low", "medium", "high"],
  defaultEffort: "medium",
  isDefault,
  security: gated,
  gate: gated ? ("daybreak" as const) : null,
});

let hosts = 0;

/** The new-session page on a Host whose Codex is ready, with Daybreak Blue saved as its default. */
const mount = async (daybreak: DaybreakAccess) => {
  hosts += 1;
  const hostKey = `gated-${hosts}`;
  const bridge = installFakeBridge();

  bridge.answerOk("harness.availability", {
    harnesses: [
      {
        harness: "codex",
        status: "ready",
        version: "0.172.0",
        minVersion: "0.100.0",
        signInKind: null,
        olderThanTested: null,
        detail: null,
        signInArgv: ["codex", "login"],
        permissionModes: ["supervised", "auto-edits", "auto"],
      },
    ],
    checkedAt: "2026-12-04T00:00:00.000Z",
  });
  bridge.answerOk("harness.models", {
    harness: "codex",
    models: [
      model("gpt-6.1-sol", "GPT-6.1-Sol", true, false),
      model("gpt-daybreak-blue-latest", "Daybreak Blue", false, true),
    ],
    switchesModel: true,
    backgroundsCommands: false,
    runsShellCommands: false,
    steersAttachments: false,
    access: { daybreak, cvp: "unknown" },
    fetchedAt: "2026-12-04T00:00:00.000Z",
  });
  settingsStore.setState({
    sessionDefaults: {
      [hostKey]: {
        codex: { model: "gpt-daybreak-blue-latest", effort: "high", permissionMode: "auto" },
      },
    },
  });

  const view = hostView(hostKey);

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [{ ...view, status: { ...view.status, capabilities: ["harness.availability"] } }],
    hostModels: { [hostKey]: hostModel([{ id: "app" }]) },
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
        <NewSessionPage
          hostKey={hostKey}
          workspaceId={WorkspaceId.make("app")}
          onStarted={() => undefined}
        />
      </TooltipProvider>
    </AppProvider>
  );

  // Availability, then the Models listing.
  await act(async () => {
    await Bun.sleep(20);
  });

  return screen;
};

test("a saved Daybreak Blue the account can't run starts on the Harness default, saying why", async () => {
  const screen = await mount("notGranted");

  expect(screen.getByTestId("model-picker").textContent).toContain("GPT-6.1-Sol");
  expect(screen.getByTestId("model-picker").textContent).not.toContain("Daybreak Blue");
  expect(screen.getByTestId("model-note").textContent).toBe(
    "Daybreak access isn't granted for this ChatGPT account, so this session starts on GPT-6.1-Sol."
  );
});

test("a saved Daybreak Blue the account has is kept, without a note", async () => {
  const screen = await mount("granted");

  expect(screen.getByTestId("model-picker").textContent).toContain("Daybreak Blue · high");
  expect(screen.queryByTestId("model-note")).toBeNull();
});
