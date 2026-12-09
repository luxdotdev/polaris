import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import type { HostView } from "../../../../shared/api.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { polaris, standInBridge } from "../../bridge.ts";
import { connectSettings, settingsStore } from "../store.ts";
import { TerminalPage } from "./TerminalPage.tsx";

let fake: FakeBridge;

let disconnect: () => void;

beforeEach(() => {
  fake = installFakeBridge();
  fake.refuse("settings.get", { code: "Unsupported", message: "not in this test" });
  disconnect = connectSettings(polaris());
  settingsStore.setState({ commandCompletion: true });
});

afterEach(() => {
  cleanup();
  disconnect();
  standInBridge(null);
});

const host = (key: string, label: string, state: HostView["status"]["state"]): HostView => ({
  ...hostView(key, state),
  label,
});

const mount = async () => {
  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [
      host("mac", "Studio", "connected"),
      host("box", "Build box", "connected"),
      host("pi", "Small pi", "offline"),
    ],
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  render(
    <AppProvider
      value={{
        connection,
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <TerminalPage />
    </AppProvider>
  );

  await act(async () => undefined);
};

test("Command completion's switch saves the Client Setting, and stays off", async () => {
  fake.answer("terminal.shellIntegration", () => ({ ok: true, value: true }));
  fake.answerOk("clientSettings.set", null);
  await mount();

  const toggle = screen.getByRole("switch", { name: "Command completion" });

  expect(toggle.getAttribute("aria-checked")).toBe("true");
  await act(async () => void fireEvent.click(toggle));

  expect(fake.sent("clientSettings.set")).toEqual([
    { key: "commandCompletionEnabled", value: false },
  ]);
  expect(settingsStore.getState().commandCompletion).toBe(false);
});

test("a refused save puts Command completion back and says why", async () => {
  fake.answer("terminal.shellIntegration", () => ({ ok: true, value: true }));
  fake.refuse("clientSettings.set", { code: "ClientSettings", message: "disk full" });
  await mount();

  await act(
    async () => void fireEvent.click(screen.getByRole("switch", { name: "Command completion" }))
  );

  expect(settingsStore.getState().commandCompletion).toBe(true);
  expect(screen.getByText("disk full")).toBeTruthy();
});

test("each connected Host has its own Shell integration switch; offline ones don't", async () => {
  fake.answer("terminal.shellIntegration", (input) => ({
    ok: true,
    value: input.hostKey === "mac",
  }));
  fake.answerOk("terminal.setShellIntegration", null);
  await mount();

  const studio = screen.getByRole("switch", { name: "Shell integration on Studio" });
  const box = screen.getByRole("switch", { name: "Shell integration on Build box" });

  expect(studio.getAttribute("aria-checked")).toBe("true");
  expect(box.getAttribute("aria-checked")).toBe("false");
  expect(screen.queryByRole("switch", { name: "Shell integration on Small pi" })).toBeNull();
  expect(screen.getByText("Off for new terminals")).toBeTruthy();

  await act(async () => void fireEvent.click(box));

  expect(fake.sent("terminal.setShellIntegration")).toEqual([{ hostKey: "box", enabled: true }]);
  expect(box.getAttribute("aria-checked")).toBe("true");
});

test("a Host whose Daemon lacks the setting says so instead of a switch", async () => {
  fake.answer("terminal.shellIntegration", (input) =>
    input.hostKey === "mac"
      ? { ok: true, value: null }
      : { ok: false, error: { code: "NotFound", message: "no such setting" } }
  );
  await mount();

  expect(screen.queryByRole("switch", { name: /Shell integration on/ })).toBeNull();
  expect(screen.getAllByText("Not available with this host’s daemon")).toHaveLength(2);
});
