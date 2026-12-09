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
  settingsStore.setState({ commandCompletion: true });
  disconnect = connectSettings(polaris());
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

  return store;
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
      : {
          ok: false,
          error: {
            code: "SettingsError",
            message: "Error: Unknown host setting: terminal.shellIntegration",
          },
        }
  );
  await mount();

  expect(screen.queryByRole("switch", { name: /Shell integration on/ })).toBeNull();
  expect(screen.getAllByText("Not available with this host’s daemon")).toHaveLength(2);
});

test("a Host that couldn't be asked says why and offers Retry, not “not available”", async () => {
  let fail = true;

  fake.answer("terminal.shellIntegration", () =>
    fail
      ? { ok: false, error: { code: "Timeout", message: "the host didn’t answer" } }
      : { ok: true, value: true }
  );
  await mount();

  expect(screen.queryByText("Not available with this host’s daemon")).toBeNull();
  expect(screen.getAllByText("Couldn’t check: the host didn’t answer")).toHaveLength(2);

  fail = false;
  await act(async () => void fireEvent.click(screen.getAllByRole("button", { name: "Retry" })[0]!));

  expect(screen.getAllByRole("switch", { name: /Shell integration on/ })).toHaveLength(1);
});

test("a refused save shows the Host's reason beside its switch", async () => {
  fake.answer("terminal.shellIntegration", () => ({ ok: true, value: false }));
  fake.refuse("terminal.setShellIntegration", { code: "SettingsError", message: "read-only file" });
  await mount();

  const studio = screen.getByRole("switch", { name: "Shell integration on Studio" });

  await act(async () => void fireEvent.click(studio));

  expect(studio.getAttribute("aria-checked")).toBe("false");
  expect(screen.getByRole("status").textContent).toBe("Couldn’t turn it on: read-only file");
});

test("a Host is read again when it reconnects", async () => {
  let on = false;

  fake.answer("terminal.shellIntegration", () => ({ ok: true, value: on }));
  const store = await mount();

  expect(
    screen.getByRole("switch", { name: "Shell integration on Studio" }).getAttribute("aria-checked")
  ).toBe("false");

  on = true;
  await act(async () => {
    store.setState({
      hosts: store
        .getState()
        .hosts.map((h) =>
          h.key === "mac" ? { ...h, status: { ...h.status, epoch: h.status.epoch + 1 } } : h
        ),
    });
  });

  expect(
    screen.getByRole("switch", { name: "Shell integration on Studio" }).getAttribute("aria-checked")
  ).toBe("true");
});

test("two refused saves in a row leave the switch where the Host confirmed it", async () => {
  const answers: Array<() => void> = [];

  fake.answer("terminal.shellIntegration", () => ({ ok: true, value: false }));
  fake.answer(
    "terminal.setShellIntegration",
    () =>
      new Promise((resolve) => {
        answers.push(() =>
          resolve({ ok: false, error: { code: "SettingsError", message: "read-only file" } })
        );
      })
  );
  await mount();

  const studio = screen.getByRole("switch", { name: "Shell integration on Studio" });

  await act(async () => void fireEvent.click(studio));
  await act(async () => void fireEvent.click(studio));
  expect(studio.getAttribute("aria-checked")).toBe("false");
  expect(fake.sent("terminal.setShellIntegration")).toEqual([{ hostKey: "mac", enabled: true }]);

  await act(async () => answers[0]!());
  expect(screen.queryByRole("status")).toBeNull();
  expect(fake.sent("terminal.setShellIntegration").at(-1)).toEqual({
    hostKey: "mac",
    enabled: false,
  });
  await act(async () => answers[1]!());

  expect(studio.getAttribute("aria-checked")).toBe("false");
  expect(screen.getByRole("status").textContent).toBe("Couldn’t turn it off: read-only file");
});

test("reopening Settings reads the saved Host value without waiting on unrelated Hosts", async () => {
  const release = Promise.withResolvers<void>();
  let saved = false;
  fake.answer("terminal.shellIntegration", ({ hostKey }) => ({
    ok: true,
    value: hostKey === "mac" && saved,
  }));
  fake.answer("terminal.setShellIntegration", async ({ enabled }) => {
    await release.promise;
    saved = enabled;

    return { ok: true, value: null };
  });
  await mount();
  await act(
    async () =>
      void fireEvent.click(screen.getByRole("switch", { name: "Shell integration on Studio" }))
  );
  cleanup();
  await mount();
  expect(screen.queryByRole("switch", { name: "Shell integration on Studio" })).toBeNull();
  expect(
    screen
      .getByRole("switch", { name: "Shell integration on Build box" })
      .getAttribute("aria-checked")
  ).toBe("false");

  await act(async () => release.resolve());
  expect(
    screen.getByRole("switch", { name: "Shell integration on Studio" }).getAttribute("aria-checked")
  ).toBe("true");
});

test("three rapid toggles send only the first and latest intent to the Host", async () => {
  const release = Promise.withResolvers<void>();
  let attempts = 0;
  fake.answerOk("terminal.shellIntegration", false);
  fake.answer("terminal.setShellIntegration", async () => {
    if (++attempts === 1) {
      await release.promise;

      return { ok: false, error: { code: "SettingsError", message: "busy" } };
    }

    return { ok: true, value: null };
  });
  await mount();
  const studio = screen.getByRole("switch", { name: "Shell integration on Studio" });

  for (let i = 0; i < 3; i++) await act(async () => void fireEvent.click(studio));
  expect(fake.sent("terminal.setShellIntegration")).toEqual([{ hostKey: "mac", enabled: true }]);
  await act(async () => release.resolve());
  expect(fake.sent("terminal.setShellIntegration")).toEqual([
    { hostKey: "mac", enabled: true },
    { hostKey: "mac", enabled: true },
  ]);
  expect(studio.getAttribute("aria-checked")).toBe("true");
  expect(screen.queryByRole("status")).toBeNull();
});

test("a quick refusal cannot hide the value the Host accepts after a delay", async () => {
  const first = Promise.withResolvers<void>();
  let hostValue = false;
  fake.answer("terminal.shellIntegration", () => ({ ok: true, value: hostValue }));
  fake.answer("terminal.setShellIntegration", async ({ enabled }) => {
    if (!enabled) return { ok: false, error: { code: "SettingsError", message: "read-only file" } };
    await first.promise;
    hostValue = true;

    return { ok: true, value: null };
  });
  await mount();
  const studio = screen.getByRole("switch", { name: "Shell integration on Studio" });
  await act(async () => void fireEvent.click(studio));
  await act(async () => void fireEvent.click(studio));
  await act(async () => first.resolve());
  expect(hostValue).toBe(true);
  expect(studio.getAttribute("aria-checked")).toBe(String(hostValue));
  expect(screen.getByRole("status").textContent).toBe("Couldn’t turn it off: read-only file");
});
