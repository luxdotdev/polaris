import "../../../test/dom.testing.ts";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { INSPECTION } from "./card/fixtures.ts";
import { clearCompletionCards } from "./card/machine.ts";
import { PredictionStatus } from "./Status.tsx";
import { predictionStore, resetPredictionStore } from "./store.ts";

beforeAll(() => {
  if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
});

const HOST = "pi";

beforeEach(() => {
  resetPredictionStore();
  const bridge = installFakeBridge();

  bridge.answerOk("prediction.server", { kind: "lm-studio", actions: [], outcome: null });
});

afterEach(() => {
  document.querySelector("textarea")?.remove();
  cleanup();
  clearCompletionCards();
  standInBridge(null);
  resetPredictionStore();
});

const ready = () =>
  predictionStore.setState({
    loaded: true,
    enabled: true,
    configured: true,
    inspections: { [HOST]: INSPECTION },
  });

const mount = () => {
  const store = createStore<AppState>(() => ({ ...initialState, hosts: [hostView(HOST)] }));

  render(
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
      <PredictionStatus hostKey={HOST} />
    </AppProvider>
  );
};

const screen = () => within(document.body);

const item = () => screen().getByTestId("prediction-status");

const card = () => screen().queryByTestId("completion-card");

const close = () => fireEvent.keyDown(screen().getByTestId("completion-card"), { key: "Escape" });

describe("the Tab completion item and its card (05-5)", () => {
  test("before the setting is read it never says completion is off", async () => {
    mount();

    expect(item().getAttribute("aria-label")).not.toContain("off");
    fireEvent.click(item());
    await waitFor(() => expect(card()).not.toBeNull());
    expect(screen().queryByText("Turn on tab completion")).toBeNull();
  });

  test("an action's line belongs to the opening it ran in", async () => {
    ready();
    mount();
    fireEvent.click(item());
    fireEvent.click(await screen().findByText("Copy llama-server command"));
    await screen().findByText("Copied the llama-server command.");
    close();
    await waitFor(() => expect(card()).toBeNull());
    fireEvent.click(item());
    await waitFor(() => expect(card()).not.toBeNull());

    expect(screen().queryByText("Copied the llama-server command.")).toBeNull();
  });

  test("closed by its settings row, it opens on hover without taking the editor's focus", async () => {
    ready();
    mount();
    const editor = document.createElement("textarea");

    document.body.append(editor);
    fireEvent.click(item());
    fireEvent.click(await screen().findByText("Tab completion settings"));
    await waitFor(() => expect(card()).toBeNull());
    act(() => editor.focus());
    fireEvent.pointerEnter(item(), { pointerType: "mouse" });
    await waitFor(() => expect(card()).not.toBeNull(), { timeout: 2000 });
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));

    expect(document.activeElement).toBe(editor);
  });

  test("an item that went away while its card was open comes back closed", async () => {
    ready();
    mount();
    fireEvent.click(item());
    await waitFor(() => expect(card()).not.toBeNull());
    cleanup();
    mount();

    expect(card()).toBeNull();
  });
});
