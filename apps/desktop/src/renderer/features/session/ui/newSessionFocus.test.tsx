import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { WorkspaceId } from "@polaris/protocol";
import { createDocsLinkOpener } from "../../../routes/docsLink.ts";
import { patchSessionUi, uiKey } from "../state.ts";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry, type CommandRegistry } from "../../../routes/commands.ts";
import { hostModel, hostView } from "../../../routes/fixtures.testing.ts";
import { installKeyboard } from "../../../routes/keyboard.ts";
import { createNavigation, type Navigation } from "../../../routes/navigation.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { polaris, standInBridge } from "../../bridge.ts";
import { createOnboarding, OnboardingProvider } from "../../onboarding/index.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { Columns } from "../../../shell/Columns.tsx";
import { shellCommands } from "../../../shell/commands.ts";
import { AppProvider } from "../../../shell/hooks.ts";

let navigation: Navigation;

let view: ReturnType<typeof render>;

let commands: CommandRegistry;

let teardown: Array<() => void> = [];

// The prompt's editor is a lazy chunk: loaded here, it mounts at once in every test.
beforeAll(() => import("../../composer/ui/PromptEditor.tsx"));

const clearDraft = () =>
  patchSessionUi(uiKey("local", "new:app"), () => ({
    draft: "",
    docsPrefill: null,
    docsNotice: null,
    attachments: [],
  }));

beforeEach(async () => {
  clearDraft();
  const fake = installFakeBridge();

  fake.refuse("settings.get", { code: "Unsupported", message: "not in this test" });
  fake.refuse("onboarding.found", { code: "Unsupported", message: "not in this test" });

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [hostView("local")],
    hostModels: { local: hostModel([{ id: "app" }]) },
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  navigation = createNavigation({ app: store, storage: null });
  commands = createCommandRegistry({ platform: "mac" });
  teardown = [
    commands.register(shellCommands({ connection, navigation, dark: () => false })),
    installKeyboard({ actions: navigation.actions, registry: commands }),
  ];
  act(() => navigation.actions.selectHost("local"));
  const onboarding = createOnboarding({ api: polaris(), store });

  view = render(
    <AppProvider value={{ connection, navigation, commands }}>
      <OnboardingProvider value={onboarding}>
        <Columns />
      </OnboardingProvider>
    </AppProvider>
  );
  // Onboarding reads its settings from the bridge.
  await act(async () => undefined);
});

afterEach(() => {
  cleanup();

  for (const off of teardown) off();

  clearDraft();
  standInBridge(null);
});

const prompt = () => document.querySelector<HTMLElement>('[data-testid="composer-input"]');

/** ⌘N as the window receives it, then the editor's lazy chunk and first update. */
const commandN = async () => {
  act(() => {
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "n", code: "KeyN", metaKey: true, cancelable: true })
    );
  });

  await view.findByTestId("composer-input", {}, { timeout: 10_000 });
  await act(async () => undefined);
};

test("⌘N leaves the new session's prompt focused", async () => {
  await commandN();

  expect(document.activeElement).toBe(prompt());
});

test("⌘N on a new-session page already open focuses its prompt again", async () => {
  await commandN();
  act(() => prompt()?.blur());

  await commandN();

  expect(prompt()).not.toBeNull();
  expect(document.activeElement).toBe(prompt());
});

const openDocs = (slug: string) =>
  createDocsLinkOpener(
    navigation,
    () => Promise.resolve({ ok: true, workspaceId: WorkspaceId.make("app") }),
    () => undefined
  )(slug, "local", () => true);

test("a docs link keeps a typed draft and the user's worktree choice", async () => {
  await commandN();
  await act(async () =>
    patchSessionUi(uiKey("local", "new:app"), () => ({ draft: "Keep my work" }))
  );
  fireEvent.keyDown(view.getByTestId("placement"), { key: "Enter" });
  fireEvent.click(await view.findByRole("menuitem", { name: "On a new worktree" }));
  expect(view.getByTestId("placement").textContent).toContain("new worktree");

  await act(() => openDocs("install"));
  expect(prompt()?.textContent).toBe("Keep my work");
  expect(view.getByTestId("placement").textContent).toContain("new worktree");
  expect(view.getByText("Kept your draft. Clear it to ask about Install Polaris.")).not.toBeNull();
});

test("docs provenance follows the prefill and hides after the draft is replaced or cleared", async () => {
  await commandN();
  await act(() => openDocs("install"));
  const caption = "From Polaris docs · Install Polaris";
  expect(view.queryByText(caption)).not.toBeNull();
  const key = uiKey("local", "new:app");
  const prefill = prompt()?.textContent;

  expect(prefill).toBeTruthy();

  await act(async () => patchSessionUi(key, () => ({ draft: `${prefill}How do I install?` })));
  expect(view.queryByText(caption)).not.toBeNull();
  await act(async () => patchSessionUi(key, () => ({ draft: "A different task" })));
  expect(view.queryByText(caption)).toBeNull();
  await act(async () => patchSessionUi(key, () => ({ draft: "" })));
  expect(view.queryByText(caption)).toBeNull();
});

test("opening a saved draft from another pane keeps the conflict message after editor mount", async () => {
  patchSessionUi(uiKey("local", "new:app"), () => ({ draft: "Keep my saved draft" }));
  await act(() => openDocs("install"));
  expect(
    await view.findByText("Kept your draft. Clear it to ask about Install Polaris.")
  ).not.toBeNull();
  expect((await view.findByTestId("composer-input", {}, { timeout: 10_000 })).textContent).toBe(
    "Keep my saved draft"
  );
});
