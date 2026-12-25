import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import type { HostView } from "../../../../shared/api.ts";
import type { AppUpdateView } from "../../../../shared/appUpdates.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { updatesStore } from "../updates/store.ts";
import {
  DEFAULT_DEVELOPER_MODE,
  DeveloperMode,
  type PolarisWorkspaceSetting,
  WorkspaceId,
} from "@polaris/protocol";
import { DEFAULT_SESSION_PREFS } from "../../../../shared/sessionPrefs.ts";
import { developerModes } from "../developerModeSync.ts";
import { settingsStore } from "../store.ts";
import { resetCommandInstall } from "../../command-install/store.ts";
import { AboutPage } from "./AboutPage.tsx";
import { drained } from "../../session/drain.testing.ts";

afterEach(() => {
  cleanup();
  standInBridge(null);
  resetCommandInstall();
  updatesStore.setState({ view: null, problem: null, changing: false });
  developerModes.setState({}, true);
  settingsStore.setState({ sessions: DEFAULT_SESSION_PREFS, developmentBuild: false });
});

const view = (patch: Partial<AppUpdateView> = {}): AppUpdateView => ({
  phase: "current",
  version: "0.5.0",
  availableVersion: null,
  readyVersion: null,
  download: null,
  failure: null,
  automatic: true,
  channel: "stable",
  lastCheckedAt: null,
  installId: "7c1e0000-0000-0000-0000-00000000a40b",
  osVersion: "27.0",
  platform: "darwin",
  arch: "arm64",
  supported: true,
  ...patch,
});

/** A connected host whose daemon reports `daemonVersion`. */
const daemonHost = (key: string, daemonVersion: string): HostView => {
  const base = hostView(key);

  return {
    ...base,
    status: {
      ...base.status,
      // SAFETY: the page reads only daemonVersion from HostInfo.
      host: { daemonVersion } as NonNullable<HostView["status"]["host"]>,
    },
  };
};

const mount = (updates: AppUpdateView, hosts: ReadonlyArray<HostView> = []) => {
  updatesStore.setState({ view: updates });
  const store = createStore<AppState>(() => ({ ...initialState, hosts }));
  const navigation = createNavigation({ app: store, storage: null });

  render(
    <AppProvider
      value={{
        connection: {
          store,
          openSession: () => () => undefined,
          setDensity: () => undefined,
          setAppearance: () => undefined,
        },
        navigation,
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <AboutPage />
    </AppProvider>
  );

  return navigation;
};

test.each(["0.5.0", "1.2.3-beta.4"])(
  "the title names the version the running app reports: %s",
  (version) => {
    mount(view({ version }));

    expect(screen.getByTestId("about-version").textContent).toBe(`Polaris ${version}`);
  }
);

test("a daemon older than the app says it can upgrade, and the aside counts the current ones", () => {
  const navigation = mount(view({ version: "0.5.0" }), [
    daemonHost("studio", "0.5.0"),
    daemonHost("pi", "0.4.2"),
    hostView("vm", "offline"),
  ]);

  const card = within(screen.getByTestId("about-daemons"));

  expect(card.getAllByTestId("daemon-version").map((el) => el.textContent)).toEqual([
    "0.5.0",
    "0.4.2 · upgrade",
  ]);
  expect(card.getByText("1 of 2 current")).not.toBeNull();
  expect(card.getByText("Offline")).not.toBeNull();

  fireEvent.click(card.getByRole("button", { name: "Open hosts" }));
  expect(navigation.store.getState().settings?.section).toBe("hosts");
});

test("the ready state offers Restart to update, and Check now still looks for a newer release", () => {
  mount(
    view({ phase: "ready", availableVersion: "0.5.1", readyVersion: "0.5.1", lastCheckedAt: 0 })
  );

  expect(screen.getByRole("button", { name: "Restart to update" })).not.toBeNull();
  expect(screen.getByRole("button", { name: "Check now" }).hasAttribute("disabled")).toBe(false);
});

test("a download shows its amount and a bar at its share; a failed one has neither", () => {
  const MB = 1_000_000;

  mount(
    view({
      phase: "downloading",
      availableVersion: "0.12.1",
      download: { version: "0.12.1", receivedBytes: 48 * MB, totalBytes: 131 * MB },
    })
  );

  const row = within(screen.getByTestId("app-update"));
  const bar = row.getByRole("progressbar", { name: "Downloading Polaris 0.12.1" });

  expect(row.getByText("48 of 131 MB · 37%")).not.toBeNull();
  expect(bar.getAttribute("aria-valuenow")).toBe("37");
  expect(row.queryByRole("button")).toBeNull();
  cleanup();
  standInBridge(null);
  resetCommandInstall();

  mount(
    view({
      phase: "failed",
      failure: { stage: "download", version: "0.12.1", percent: 61 },
    })
  );

  const failed = within(screen.getByTestId("app-update"));

  expect(failed.getByText("Couldn't download Polaris 0.12.1")).not.toBeNull();
  expect(failed.queryByRole("progressbar")).toBeNull();
  expect(failed.getByRole("button", { name: "Try again" })).not.toBeNull();
});

test("checking shows the spinner and offers nothing to press in the row", () => {
  mount(view({ phase: "checking" }));

  const row = within(screen.getByTestId("app-update"));

  expect(row.getByText("Checking for updates…")).not.toBeNull();
  expect(row.getByTestId("app-update-spinner")).not.toBeNull();
  expect(row.queryByRole("button")).toBeNull();
});

test("with automatic checks off, the install ID is not sent", () => {
  mount(view({ automatic: false }));

  const fields = within(screen.getByTestId("update-fields"));

  expect(fields.getByText("Not sent while automatic checks are off")).not.toBeNull();
  expect(fields.queryByText(/7c1e/)).toBeNull();
});

test("the Channel row matches the Channel, and choosing Nightly asks main to switch", async () => {
  const requests: Array<{ method: string; input: unknown }> = [];

  standInBridge({
    request: (method, input) => {
      if (method === "commandInstall.get") {
        // SAFETY: commandInstall.get returns a CommandInstallView; this fixture has no local install.
        return Promise.resolve({
          ok: true,
          value: { supported: false, available: false, dismissed: true, links: [] },
        }) as never;
      }

      requests.push({ method, input });

      // SAFETY: the test answers only updates.setChannel, whose output is an AppUpdateView.
      return Promise.resolve({ ok: true, value: view({ channel: "nightly" }) }) as never;
    },
    subscribe: () => () => undefined,
    onAppEvent: () => () => undefined,
  });
  mount(view({ channel: "stable" }));

  const channel = within(screen.getByTestId("app-update-channel"));

  expect(screen.getByText("Stable channel")).not.toBeNull();
  expect(
    screen.getByText("Nightly is a prerelease built from main each night, and may break")
  ).not.toBeNull();
  expect(channel.getByRole("radio", { name: "Stable" }).getAttribute("aria-checked")).toBe("true");

  fireEvent.click(channel.getByRole("radio", { name: "Nightly" }));
  await act(drained);
  expect(updatesStore.getState().view?.channel).toBe("nightly");
  expect(requests).toEqual([{ method: "updates.setChannel", input: { channel: "nightly" } }]);
  expect(screen.getByText("Nightly channel")).not.toBeNull();
});

test("an unsupported build can't switch Channel", () => {
  mount(view({ supported: false }));

  for (const name of ["Stable", "Nightly"])
    expect(
      within(screen.getByTestId("app-update-channel"))
        .getByRole("radio", { name })
        .hasAttribute("disabled")
    ).toBe(true);
});

const developerSwitch = () =>
  within(screen.getByTestId("about-developer-mode")).getByRole("switch", {
    name: /Developer mode/,
  });

test("Developer Mode is off by default, and the switch turns it on for every host", () => {
  mount(view());

  expect(developerSwitch().getAttribute("aria-checked")).toBe("false");
  fireEvent.click(developerSwitch());

  expect(settingsStore.getState().sessions.developerMode).toBe(true);
  expect(developerSwitch().getAttribute("aria-checked")).toBe("true");
});

test("in Polaris Dev the switch is on and locked, whatever the setting says", () => {
  settingsStore.setState({ developmentBuild: true });
  mount(view());

  expect(developerSwitch().getAttribute("aria-checked")).toBe("true");
  expect(developerSwitch().hasAttribute("disabled")).toBe(true);
  expect(screen.getByText(/On in Polaris Dev/)).not.toBeNull();

  fireEvent.click(developerSwitch());
  expect(settingsStore.getState().sessions.developerMode).toBe(false);
});

test("each host shows its Polaris workspace and how it was found", () => {
  const studio = hostView("studio");
  const pi = hostView("pi");

  const withMode = (h: HostView): HostView => ({
    ...h,
    status: { ...h.status, capabilities: ["developer-mode"] },
  });

  developerModes.setState({
    studio: {
      kind: "mode",
      mode: DeveloperMode.make({
        stored: false,
        leases: 0,
        fromSource: false,
        effective: false,
        polarisWorkspaceId: WorkspaceId.make("polaris"),
        polarisWorkspaceSource: "remote",
      }),
    },
    pi: { kind: "mode", mode: DEFAULT_DEVELOPER_MODE },
  });
  mount(view(), [withMode(studio), withMode(pi), hostView("old")]);

  const card = within(screen.getByTestId("about-developer-mode"));

  expect(card.getByText("polaris · by git remote")).not.toBeNull();
  expect(card.getByText("No Polaris workspace found")).not.toBeNull();
  expect(card.queryByText("old")).toBeNull();
});

describe("a host's Polaris workspace is the user's to turn off (ENG-1402)", () => {
  const studio: HostView = (() => {
    const base = hostView("studio");

    return { ...base, status: { ...base.status, capabilities: ["developer-mode"] } };
  })();

  const mode = (setting?: PolarisWorkspaceSetting) => {
    const base = {
      stored: false,
      leases: 0,
      fromSource: false,
      effective: false,
      polarisWorkspaceId: null,
      polarisWorkspaceSource: null,
    };

    return DeveloperMode.make(
      setting === undefined ? base : { ...base, polarisWorkspaceSetting: setting }
    );
  };

  const show = (current: DeveloperMode) => {
    developerModes.setState({ studio: { kind: "mode", mode: current } });
    mount(view(), [studio]);

    return within(screen.getByTestId("about-developer-mode"));
  };

  const options = async (card: ReturnType<typeof show>) => {
    await act(async () => {
      fireEvent.keyDown(card.getByRole("combobox"), { key: "ArrowDown" });
    });

    return screen.getAllByRole("option").map((option) => option.textContent);
  };

  test("Off asks that host for none, and the row says so", async () => {
    const bridge = installFakeBridge();
    bridge.answer("developerMode.setWorkspace", () => ({ ok: true, value: mode("off") }));
    const card = show(mode("remote"));

    expect(await options(card)).toEqual(["Find by git remote", "Off"]);
    await act(async () => {
      fireEvent.keyDown(screen.getByRole("option", { name: "Off" }), { key: "Enter" });
    });

    expect(bridge.sent("developerMode.setWorkspace")).toEqual([
      { hostKey: "studio", workspaceId: null, off: true },
    ]);
    expect(card.getByText("No workspace is treated as Polaris's own")).not.toBeNull();
    expect(card.getByRole("combobox").textContent).toContain("Off");
  });

  test("a daemon that can't turn it off doesn't offer it", async () => {
    expect(await options(show(mode()))).toEqual(["Find by git remote"]);
  });

  test("a chosen workspace that was removed says so instead of reading as found by remote", () => {
    const card = show(mode("chosen"));

    expect(card.getByText("The chosen workspace isn't on this host now")).not.toBeNull();
    expect(card.getByRole("combobox").textContent).toContain("Removed workspace");
  });
});
