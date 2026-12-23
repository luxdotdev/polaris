import "../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Schema } from "effect";
import { createStore } from "zustand/vanilla";
import { createCommandInstaller } from "../../../main/commandInstall.ts";
import { RequestInputs } from "../../../shared/contract.ts";
import type { PolarisApi } from "../../../shared/api.ts";
import { createCommandRegistry } from "../../routes/commands.ts";
import { createNavigation } from "../../routes/navigation.ts";
import { AppProvider } from "../../shell/hooks.ts";
import { initialState } from "../../store/store.ts";
import { standInBridge } from "../bridge.ts";
import { CommandInstallCard, CommandInstallSetup } from "./CommandInstall.tsx";
import { commandInstallStore, resetCommandInstall } from "./store.ts";

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "command-ui-"));
  const target = join(home, ".polaris/bin/current/polaris");
  mkdirSync(join(home, ".polaris/bin/current"), { recursive: true });
  writeFileSync(target, "#!/bin/sh\n");
  chmodSync(target, 0o755);
  resetCommandInstall();
});

afterEach(() => {
  cleanup();
  standInBridge(null);
  resetCommandInstall();
  rmSync(home, { recursive: true, force: true });
});

const mount = (refuseChange = false) => {
  let dismissed = false;

  const installer = createCommandInstaller({
    userHome: home,
    systemBin: join(home, "usr/local/bin"),
    platform: "darwin",
    path: () => "/usr/bin",
    dismissed: () => dismissed,
    dismiss: () => {
      dismissed = true;
    },
  });

  const api: PolarisApi = {
    request: (method, input) => {
      const run = async () => {
        if (method === "commandInstall.get") return installer.get();

        if (method === "commandInstall.dismiss") return installer.dismiss();

        if (refuseChange) throw new Error("Couldn't link the command");

        const { action, location } = Schema.decodeUnknownSync(
          RequestInputs["commandInstall.change"]
        )(input);

        return installer.change(action, location);
      };

      // SAFETY: these components request only CommandInstallView-returning methods.
      return run().then(
        (value) => ({ ok: true, value }),
        (error) => ({ ok: false, error: { code: "Failed", message: String(error) } })
      ) as never;
    },
    subscribe: () => () => {},
    onAppEvent: () => () => {},
  };

  standInBridge(api);
  const store = createStore(() => initialState);
  const navigation = createNavigation({ app: store, storage: null });
  const commands = createCommandRegistry({ platform: "mac" });
  render(
    <AppProvider
      value={{
        connection: {
          store,
          openSession: () => () => {},
          setDensity: () => {},
          setAppearance: () => {},
        },
        navigation,
        commands,
      }}
    >
      <CommandInstallSetup />
      <CommandInstallCard />
    </AppProvider>
  );

  return { commands, navigation };
};

test("first-run install creates a real link, shows PATH guidance, and palette uninstall removes it", async () => {
  const { commands } = mount();
  const install = await screen.findByRole("button", { name: "Install polaris command" });
  await act(async () => {
    fireEvent.click(install);
  });
  expect(screen.getByRole("button", { name: "Uninstall" })).not.toBeNull();
  expect(readlinkSync(join(home, ".local/bin/polaris"))).toBe(
    join(home, ".polaris/bin/current/polaris")
  );
  expect(screen.getByText(/Add/).textContent).toContain("PATH");
  expect(commands.palette().some((row) => row.title === "Uninstall polaris command")).toBe(true);
  await act(async () => {
    commands.runAny("command.uninstall.user");
  });
  expect(screen.getByRole("button", { name: "Install" })).not.toBeNull();
  expect(commandInstallStore.getState().view?.links[0]?.state).toBe("absent");
  expect(screen.queryByRole("region", { name: "Command line setup" })).toBeNull();
});

test("Not now dismisses the first-run offer while Settings and command menu keep Install", async () => {
  const { commands, navigation } = mount();
  const dismiss = await screen.findByRole("button", { name: "Not now" });
  await act(async () => {
    fireEvent.click(dismiss);
  });
  expect(screen.queryByRole("region", { name: "Command line setup" })).toBeNull();
  expect(screen.getByRole("button", { name: "Install" }).hasAttribute("disabled")).toBe(false);
  let choose: (() => void) | undefined;
  commands.onFollowUp((step) => {
    choose = step.choices[0]?.run;
  });
  expect(commands.runAny("command.install")).toBe(true);
  expect(choose).not.toBeUndefined();
  await act(async () => {
    choose?.();
  });
  expect(navigation.store.getState().settings?.section).toBe("about");
  expect(screen.getByRole("button", { name: "Uninstall" })).not.toBeNull();
});

test("a change that fails in Settings says so on the card, not on the setup row (01-5)", async () => {
  mount(true);
  const install = await screen.findByRole("button", { name: "Install" });

  await act(async () => {
    fireEvent.click(install);
  });

  const row = screen.getByRole("region", { name: "Command line setup" });

  expect(screen.getByTestId("command-install-card").textContent).toContain(
    "Couldn't link the command"
  );
  expect(row.textContent).not.toContain("Couldn't link the command");
  expect(row.textContent).toContain("Run polaris from your terminal");
});

test("an install that fails from the setup row says so there", async () => {
  mount(true);
  const install = await screen.findByRole("button", { name: "Install polaris command" });

  await act(async () => {
    fireEvent.click(install);
  });

  expect(screen.getByRole("region", { name: "Command line setup" }).textContent).toContain(
    "Couldn't link the command"
  );
});
