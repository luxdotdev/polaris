import "../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import type { MachineView, RequestOutput, Result } from "../../../shared/api.ts";
import { createCommandRegistry } from "../../routes/commands.ts";
import { createNavigation } from "../../routes/navigation.ts";
import { AppProvider } from "../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../test/bridge.testing.ts";
import { standInBridge } from "../bridge.ts";
import { resetAddHost } from "./addHost.ts";
import { HostsSettingsPage } from "./HostsSettingsPage.tsx";

let fake: FakeBridge;

let finishAdd: ((answer: Result<RequestOutput<"machines.add">>) => void) | null;

const THIS_MAC: MachineView = {
  daemon: null,
  key: "local",
  kind: "local",
  label: "This Mac",
  colour: null,
  alias: null,
  target: null,
  enabled: true,
  forwardAgent: false,
  remoteCommand: null,
  status: null,
  install: null,
};

const studio: MachineView = {
  ...THIS_MAC,
  key: "ssh:studio",
  kind: "ssh",
  label: "studio",
  alias: "studio",
};

beforeEach(() => {
  resetAddHost();
  fake = installFakeBridge();
  finishAdd = null;
  fake.answerOk("machines.wslDistros", { status: "unsupported", distros: [], detail: null });
  fake.answerOk("machines.sshAliases", [
    { alias: "studio", hostName: "10.0.0.2", user: "ada" },
    { alias: "pi", hostName: null, user: null },
  ]);
  fake.answer(
    "machines.add",
    () =>
      new Promise((resolve) => {
        finishAdd = resolve;
      })
  );
});

afterEach(() => {
  cleanup();
  resetAddHost();
  standInBridge(null);
});

const settle = () => act(async () => await Promise.resolve());

const mount = () => {
  const store = createStore<AppState>(() => initialState);

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  return render(
    <AppProvider
      value={{
        connection,
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <HostsSettingsPage adding />
    </AppProvider>
  );
};

const feed = (machines: ReadonlyArray<MachineView>) =>
  act(async () => {
    fake.feeds("machines").forEach((f) => f.listener.items([machines]));
    await Promise.resolve();
  });

const pickStudio = async () => {
  fireEvent.click(await screen.findByRole("radio", { name: /studio/ }));
};

const addButton = () => screen.getByRole("button", { name: "Add host" });

const answerAdd = (key: string) =>
  act(async () => {
    finishAdd?.({ ok: true, value: { key } });
    await Promise.resolve();
  });

test("Cancel while the add is in flight: the late answer never opens the Host's page", async () => {
  mount();
  await feed([THIS_MAC]);
  await pickStudio();
  fireEvent.click(addButton());
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

  await answerAdd(studio.key);
  await feed([THIS_MAC, studio]);

  expect(screen.queryByTestId("hosts-settings")).not.toBeNull();
  expect(screen.queryByTestId("add-machine")).toBeNull();
});

test("while adding, the lists, fields and Add host can't change what is being sent", async () => {
  mount();
  await feed([THIS_MAC]);
  await pickStudio();
  const form = within(screen.getByTestId("add-machine"));

  // The name, the aliases and the colours, and Forward ssh-agent.
  const controls = () => [
    form.getByRole("textbox"),
    ...form.getAllByRole("radio"),
    form.getByRole("switch", { name: "Forward ssh-agent" }),
  ];

  expect(controls().filter((c) => c.hasAttribute("disabled"))).toHaveLength(0);
  fireEvent.click(addButton());

  expect(addButton()).toHaveProperty("disabled", true);
  expect(controls().filter((c) => !c.hasAttribute("disabled"))).toHaveLength(0);
  fireEvent.click(screen.getByRole("radio", { name: /pi/ }));
  expect(screen.getByRole("radio", { name: /studio/ }).getAttribute("aria-checked")).toBe("true");
});

test("added before the machines feed carries it: the form says so, then the Host's page opens", async () => {
  mount();
  await feed([THIS_MAC]);
  await pickStudio();
  fireEvent.click(addButton());
  await answerAdd(studio.key);

  expect(screen.queryByTestId("add-machine")?.textContent).toContain("Added. Opening studio…");
  expect(screen.queryByRole("button", { name: /Add a host/ })).toBeNull();

  await feed([THIS_MAC, studio]);
  expect(screen.queryByTestId("hosts-settings")).toBeNull();
});

test("~/.ssh/config that can't be read says so, not that it has no hosts, and reads again", async () => {
  fake.refuse("machines.sshAliases", { code: "Unavailable", message: "permission denied" });
  mount();
  await feed([THIS_MAC]);
  await settle();

  const card = screen.getByTestId("add-machine");
  expect(card.textContent).toContain("Couldn't read ~/.ssh/config: permission denied");
  expect(card.textContent).not.toContain("No other hosts");

  fake.answerOk("machines.sshAliases", [{ alias: "studio", hostName: null, user: null }]);
  fireEvent.click(screen.getByRole("button", { name: "Read again" }));
  expect(await screen.findByRole("radio", { name: /studio/ })).not.toBeNull();
});

test("a pick no longer offered (it was added meanwhile) can't be added", async () => {
  mount();
  await feed([THIS_MAC]);
  await pickStudio();
  expect(addButton()).toHaveProperty("disabled", false);

  await feed([THIS_MAC, studio]);
  expect(addButton()).toHaveProperty("disabled", true);
});

test("a Host removed elsewhere while its page is open goes back to the list, not a stuck Added", async () => {
  mount();
  await feed([THIS_MAC]);
  await pickStudio();
  fireEvent.click(addButton());
  await answerAdd(studio.key);
  await feed([THIS_MAC, studio]);
  expect(screen.queryByTestId("hosts-settings")).toBeNull();

  await feed([THIS_MAC]);

  expect(screen.queryByTestId("hosts-settings")).not.toBeNull();
  expect(screen.queryByText(/Added\. Opening/)).toBeNull();
  expect(screen.queryByRole("button", { name: /Add a host/ })).not.toBeNull();
});

test("while adding, Look again for WSL can't be pressed", async () => {
  fake.answerOk("machines.wslDistros", { status: "no-distros", distros: [], detail: null });
  mount();
  await feed([THIS_MAC]);
  await pickStudio();
  expect(screen.getByRole("button", { name: "Look again" })).toHaveProperty("disabled", false);

  fireEvent.click(addButton());

  expect(screen.getByRole("button", { name: "Look again" })).toHaveProperty("disabled", true);
});

test("while adding, Read again for ~/.ssh/config can't be pressed", async () => {
  fake.refuse("machines.sshAliases", { code: "Unavailable", message: "permission denied" });
  fake.answerOk("machines.wslDistros", {
    status: "distros",
    distros: [{ name: "Ubuntu", version: 2, state: "running", isDefault: true, unsupported: null }],
    detail: null,
  });
  mount();
  await feed([THIS_MAC]);
  fireEvent.click(await screen.findByRole("radio", { name: /Ubuntu/ }));
  expect(screen.getByRole("button", { name: "Read again" })).toHaveProperty("disabled", false);

  fireEvent.click(addButton());

  expect(screen.getByRole("button", { name: "Read again" })).toHaveProperty("disabled", true);
});
