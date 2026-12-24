import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { HarnessAvailability, HostHarnesses } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import type { HostView, MachineView, Plain } from "../../../../shared/api.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { HarnessesCard } from "./HarnessesCard.tsx";

let fake: FakeBridge;

beforeEach(() => {
  fake = installFakeBridge();
});

afterEach(() => {
  cleanup();
  standInBridge(null);
});

const availability = (
  harness: string,
  status: HarnessAvailability["status"]
): Plain<HarnessAvailability> => ({
  harness,
  status,
  version: "2.1.312",
  minVersion: "2.1.0",
  signInKind: null,
  olderThanTested: null,
  detail: null,
  signInArgv: [`/opt/${harness}`, "login"],
  permissionModes: ["supervised"],
});

const report = (
  claude: HarnessAvailability["status"],
  codex: HarnessAvailability["status"]
): Plain<HostHarnesses> => ({
  harnesses: [availability("claude", claude), availability("codex", codex)],
  checkedAt: "2026-10-30T00:00:00Z",
});

const mount = async () => {
  const first = report("needs-sign-in", "needs-sign-in");
  fake.answerOk("harness.availability", first);
  const base = hostView("vm");

  const host: HostView = {
    ...base,
    status: { ...base.status, capabilities: ["harness.availability"] },
  };

  const store = createStore<AppState>(() => ({ ...initialState, hosts: [host] }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const machine: MachineView = {
    daemon: null,
    key: "vm",
    kind: "ssh",
    label: "Linux VM",
    colour: null,
    alias: null,
    target: null,
    enabled: true,
    forwardAgent: false,
    remoteCommand: null,
    status: host.status,
    install: null,
  };

  render(
    <AppProvider
      value={{
        connection,
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <TooltipProvider>
        <HarnessesCard machine={machine} />
      </TooltipProvider>
    </AppProvider>
  );

  const says = (next: Plain<HostHarnesses>) =>
    act(async () =>
      fake.feeds("harness.availability").forEach((feed) => feed.listener.items([next]))
    );

  await says(first);

  return says;
};

const click = (name: string) =>
  act(async () => void fireEvent.click(screen.getByRole("button", { name })));

const terminals = () =>
  screen
    .queryAllByTestId("harness-terminal")
    .map((t) => t.parentElement?.getAttribute("aria-label"));

test("a host's sign-in terminals stay until their Close: through a second one, and once signed in (ENG-1629)", async () => {
  const says = await mount();
  await click("Sign in to Claude Code");
  await click("Sign in to Codex");

  const both = ["Sign in to Claude Code on Linux VM", "Sign in to Codex on Linux VM"];
  expect(terminals()).toEqual(both);
  const running = screen.getAllByTestId("harness-terminal");

  await says(report("ready", "needs-sign-in"));
  expect(terminals()).toEqual(both);
  screen.getAllByTestId("harness-terminal").forEach((t, i) => expect(t).toBe(running[i]!));

  await act(async () => void fireEvent.click(screen.getAllByRole("button", { name: "Close" })[0]!));
  expect(terminals()).toEqual(["Sign in to Codex on Linux VM"]);
});
