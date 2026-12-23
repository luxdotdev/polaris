import "../../../test/dom.testing.ts";
import { WorkspaceId } from "@polaris/protocol";
import { Predicate } from "effect";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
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
import { polaris } from "../../bridge.ts";
import { connectSettings, settingsStore } from "../../settings/index.ts";
import { patchSessionUi, uiKey } from "../state.ts";
import { NewSessionPage } from "./NewSessionPage.tsx";
import { drained } from "../drain.testing.ts";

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

interface Case {
  readonly daybreak: DaybreakAccess;
  /** codex/models.ts leaves Daybreak Blue out of a catalog that hasn't granted it. */
  readonly listed?: boolean;
  /** The Models listing answers once this resolves. */
  readonly after?: Promise<void>;
}

/** The new-session page on a Host whose Codex is ready, with Daybreak Blue saved as its default. */
const mount = async ({ daybreak, listed = true, after = Promise.resolve() }: Case) => {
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

  const models = [
    model("gpt-6.1-sol", "GPT-6.1-Sol", true, false),
    ...(listed ? [model("gpt-daybreak-blue-latest", "Daybreak Blue", false, true)] : []),
  ];

  const listing = {
    harness: "codex",
    models,
    switchesModel: true,
    backgroundsCommands: false,
    stopsSubagents: false,
    runsShellCommands: false,
    steersAttachments: false,
    access: { daybreak, cvp: "unknown" as const },
    fetchedAt: "2026-12-04T00:00:00.000Z",
  };

  bridge.answer("harness.models", async () => {
    await after;

    return { ok: true, value: listing };
  });
  bridge.answerOk("dispatch", { sequence: null });
  patchSessionUi(uiKey(hostKey, "new:app"), () => ({ draft: "Audit the auth flow" }));

  const saved = {
    codex: { model: "gpt-daybreak-blue-latest", effort: "high", permissionMode: "auto" as const },
  };

  // The page asks the settings store's bridge for the saved defaults: point it at this one.
  bridge.refuse("settings.get", { code: "Unsupported", message: "not in this test" });
  bridge.answerOk("settings.getSessionDefaults", saved);
  connectSettings(polaris());
  settingsStore.setState({ sessionDefaults: { [hostKey]: saved } });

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
    await drained();
  });

  return { screen, bridge };
};

/** Send, then the Model the dispatched StartSession carries. */
const submit = async ({ screen, bridge }: Awaited<ReturnType<typeof mount>>) => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await drained();
  });

  return bridge
    .sent("dispatch")
    .flatMap(({ command }) => (Predicate.isTagged(command, "StartSession") ? [command.model] : []));
};

test.each([
  ["listed", true],
  ["left out of the catalog", false],
])(
  "a saved Daybreak Blue the account can't run, %s, starts on the Harness default, saying why",
  async (_, listed) => {
    const page = await mount({ daybreak: "notGranted", listed });

    expect(page.screen.getByTestId("model-picker").textContent).toContain("GPT-6.1-Sol");
    expect(page.screen.getByTestId("model-note").textContent).toBe(
      "Daybreak access isn't granted for this ChatGPT account, so this session starts on GPT-6.1-Sol."
    );
    expect(await submit(page)).toEqual(["gpt-6.1-sol"]);
  }
);

test("a saved Daybreak Blue the account has starts on it, without a note", async () => {
  const page = await mount({ daybreak: "granted" });

  expect(page.screen.queryByTestId("model-note")).toBeNull();
  expect(await submit(page)).toEqual(["gpt-daybreak-blue-latest"]);
});

test("a saved Daybreak Blue waits to start until the Models listing says whether it can run", async () => {
  const listing = Promise.withResolvers<void>();
  const page = await mount({ daybreak: "granted", after: listing.promise });
  const waits = () => page.screen.getByRole("button", { name: "Send" }).hasAttribute("disabled");

  expect(waits()).toBe(true);
  expect(await submit(page)).toEqual([]);

  await act(async () => {
    listing.resolve();
    await drained();
  });
  expect(waits()).toBe(false);
  expect(await submit(page)).toEqual(["gpt-daybreak-blue-latest"]);
});
