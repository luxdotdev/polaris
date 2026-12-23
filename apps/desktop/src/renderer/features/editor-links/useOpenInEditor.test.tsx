/** A `~/…` link on a Host whose home folder isn't known says why it doesn't open. */
import "../../test/dom.testing.ts";
import { HostId, HostInfo } from "@polaris/protocol";
import { dismissToast, Toaster } from "@polaris/ui";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import type { HostView } from "../../../shared/api.ts";
import { createCommandRegistry } from "../../routes/commands.ts";
import { editorRoute } from "../../routes/editor.ts";
import { hostModel, hostView } from "../../routes/fixtures.testing.ts";
import { createNavigation } from "../../routes/navigation.ts";
import { AppProvider } from "../../shell/hooks.ts";
import { type AppState, initialState } from "../../store/store.ts";
import { installFakeBridge } from "../../test/bridge.testing.ts";
import { standInBridge } from "../bridge.ts";
import { useOpenInEditor } from "./useOpenInEditor.ts";

afterEach(() => {
  // Sonner keeps toasts across files: none of ours may greet the next one.
  dismissToast();
  cleanup();
  standInBridge(null);
  editorRoute.setState({ request: null });
});

const INFO = new HostInfo({
  hostId: HostId.make("h-pi"),
  hostname: "pi",
  platform: "linux-arm64",
  daemonVersion: "0.1.0",
  homeDir: "/home/ada",
  startedAt: "2026-10-01T10:00:00.000Z",
});

const pi = (host: HostView["status"]["host"]): HostView => {
  const base = hostView("pi", host === null ? "offline" : "connected");

  return { ...base, label: "Raspberry Pi 4", status: { ...base.status, host } };
};

const Link = () => {
  const open = useOpenInEditor();

  return (
    <button type="button" onClick={() => open({ hostKey: "pi", path: "~/x.ts", line: 3 })}>
      ~/x.ts:3
    </button>
  );
};

const openLink = (host: HostView["status"]["host"]) => {
  installFakeBridge();

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [pi(host)],
    hostModels: { pi: hostModel([{ id: "ledger" }]) },
  }));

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
      <Link />
      <Toaster />
    </AppProvider>
  );

  fireEvent.click(screen.getByRole("button", { name: "~/x.ts:3" }));
};

test("a home link says why it can't open until the Host's home folder is known", async () => {
  openLink(null);

  expect(await screen.findByText("Couldn't open ~/x.ts")).not.toBeNull();
  expect(screen.getByText(/home folder on Raspberry Pi 4 isn't known/)).not.toBeNull();
  expect(editorRoute.getState().request).toBeNull();
});

test("a home link opens under the Host's home once it is known", () => {
  openLink(INFO);

  expect(editorRoute.getState().request).toMatchObject({ path: "/home/ada/x.ts", line: 3 });
});
