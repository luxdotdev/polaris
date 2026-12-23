import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import {
  type PolarisApi,
  WEB_CLIENT_CAPABILITIES,
  type HostView,
} from "../../../desktop/src/shared/api.ts";
import {
  clientCapabilities,
  hasClientCapability,
  rawBridge,
  standInBridge,
} from "../../../desktop/src/renderer/features/bridge.ts";
import {
  PLACES,
  settingsNav,
  visiblePlaces,
} from "../../../desktop/src/renderer/features/mission-control/places/index.ts";
import { buildGroups } from "../../../desktop/src/renderer/features/open-folder/rows.ts";
import { saveableHost } from "../../../desktop/src/renderer/features/save-copy/target.ts";
import { TerminalDock } from "../../../desktop/src/renderer/features/terminal/ui/TerminalDock.tsx";
import { revealInFinderEntry } from "../../../desktop/src/renderer/shell/menu/index.ts";
import { installFakeBridge } from "../../../desktop/src/renderer/test/bridge.testing.ts";
import { AppProvider } from "../../../desktop/src/renderer/shell/hooks.ts";
import { connect } from "../../../desktop/src/renderer/store/store.ts";
import { createNavigation } from "../../../desktop/src/renderer/routes/navigation.ts";
import { createCommandRegistry } from "../../../desktop/src/renderer/routes/commands.ts";
import { TitleBar } from "../../../desktop/src/renderer/shell/TitleBar.tsx";
import { AboutPage } from "../../../desktop/src/renderer/features/settings/ui/AboutPage.tsx";
import { PullList } from "../../../desktop/src/renderer/features/pulls/ui/PullList.tsx";
import { TooltipProvider } from "@polaris/ui";
import { HostId, HostInfo } from "@polaris/protocol";
import { hostModel } from "../../../desktop/src/renderer/routes/fixtures.testing.ts";
import { REQUEST_CLASSIFICATION, SUBSCRIPTION_CLASSIFICATION } from "./classification.ts";

const makeBridge = (capabilities?: PolarisApi["capabilities"]): PolarisApi => {
  const fake = installFakeBridge();

  fake.answerOk("cache.get", []);
  const base = rawBridge();

  if (base === null) throw new Error("expected fake bridge");

  return capabilities === undefined ? base : { ...base, capabilities };
};

const renderWithShell = (api: PolarisApi, ui: React.ReactElement) => {
  standInBridge(api);
  const connection = connect(api);

  connection.store.setState({ hostModels: { h1: hostModel([{ id: "ws1" }]) } });
  const navigation = createNavigation({ app: connection.store, storage: null });
  const commands = createCommandRegistry();

  return render(
    <AppProvider value={{ connection, navigation, commands }}>
      <TooltipProvider>{ui}</TooltipProvider>
    </AppProvider>
  );
};

afterEach(() => {
  cleanup();
  standInBridge(null);
});

describe("Web App client capability flag hiding", () => {
  test("the Desktop App has every capability; the Web App none whose requests or feeds it refuses", () => {
    standInBridge(makeBridge());
    expect(Object.values(clientCapabilities()).every(Boolean)).toBe(true);

    standInBridge(makeBridge(WEB_CLIENT_CAPABILITIES));

    const refused = [
      ...Object.values(REQUEST_CLASSIFICATION),
      ...Object.values(SUBSCRIPTION_CLASSIFICATION),
    ].flatMap(({ web, hiddenBy }) => (web === "hidden" && hiddenBy ? [hiddenBy] : []));

    // Prediction and the Simulator have no other Web App test.
    expect(refused).toContain("prediction");
    expect(refused).toContain("simulator");
    expect([...new Set(refused)].filter(hasClientCapability)).toEqual([]);
  });

  test("Settings nav and Mission Control hide main-only and v1-excluded sections and Edit view", () => {
    standInBridge(makeBridge(WEB_CLIENT_CAPABILITIES));

    const nav = settingsNav(PLACES);
    const sections = [...nav.groups.flatMap((g) => g.sections), ...nav.foot];

    expect(sections).not.toContain("hosts");
    expect(sections).not.toContain("github");
    expect(sections).not.toContain("account");
    expect(sections).not.toContain("devices");
    expect(sections).not.toContain("editor");
    expect(sections).not.toContain("workspaces");
    expect(sections).not.toContain("terminal");

    // Their RPCs are Desktop App only (WCU, ENG-1705).
    for (const local of [
      "traces",
      "memory",
      "constellations",
      "usage",
      "attachments",
      "extensions",
      "voice",
      "reviewer",
    ] as const)
      expect(sections).not.toContain(local);

    expect(sections).toContain("appearance");
    expect(sections).toContain("sessions");
    expect(sections).toContain("harnesses");
    expect(sections).toContain("about");

    const places = visiblePlaces(PLACES, {
      visibleViews: ["orchestrate", "review", "edit", "data"],
      hostKey: "h1",
    });

    expect(places.some((p) => p.id === "view.edit")).toBe(false);
    expect(places.some((p) => p.id === "view.orchestrate")).toBe(true);
    expect(places.some((p) => p.id === "view.review")).toBe(true);
  });

  test("TitleBar hides Edit tab, AboutPage hides Updates/CLI install, PullList hides GitHub chrome", () => {
    const api = makeBridge(WEB_CLIENT_CAPABILITIES);
    const { queryByText } = renderWithShell(api, <TitleBar />);

    expect(queryByText("Edit")).toBeNull();
    expect(queryByText("Orchestrate")).not.toBeNull();
    expect(queryByText("Review")).not.toBeNull();

    cleanup();
    const about = renderWithShell(api, <AboutPage />);

    expect(about.queryByTestId("about-updates")).toBeNull();
    expect(about.queryByTestId("command-install-card")).toBeNull();
    expect(about.queryByTestId("about-daemons")).not.toBeNull();

    cleanup();
    const pulls = renderWithShell(api, <PullList onAddAccount={() => {}} />);

    expect(pulls.queryByText("Add GitHub account")).toBeNull();
    expect(pulls.queryByText("No sessions ready for review")).not.toBeNull();
  });

  test.each([
    ["Desktop App", undefined, true],
    ["Web App", WEB_CLIENT_CAPABILITIES, false],
  ] as const)("on the %s, a Workspace's terminal strip is shown: %p", (_, capabilities, shown) => {
    const dock = renderWithShell(
      makeBridge(capabilities),
      <TerminalDock hostKey="h1" workspaceId="ws1">
        <div>panel content</div>
      </TerminalDock>
    );

    expect(dock.queryByTestId("terminal-toggle") !== null).toBe(shown);
    expect(dock.queryByText("panel content")).not.toBeNull();
  });

  test("fileDialogs=false hides Finder folder picker row and Reveal in Finder menu entry", () => {
    standInBridge(makeBridge(WEB_CLIENT_CAPABILITIES));

    const fakeLocalHost: HostView = {
      key: "local",
      label: "This Mac",
      colour: null,
      alias: null,
      kind: "local",
      proofHarness: false,
      status: {
        state: "connected",
        failure: null,
        attempt: 0,
        since: 0,
        nextAttemptAt: null,
        host: null,
        capabilities: [],
        epoch: 1,
        latencyMs: 1,
        lastSeenAt: null,
      },
    };

    const groups = buildGroups({
      host: fakeLocalHost,
      typed: "~",
      listing: { kind: "listed", entries: [] },
      workspaces: [],
      recent: [],
    });

    expect(groups.flatMap((g) => g.rows).some((r) => r.target.kind === "finder")).toBe(false);
    expect(revealInFinderEntry("local", "/Users/dev/repo")).toBeNull();

    const relayHost: HostView = {
      ...fakeLocalHost,
      kind: "relay",
      status: {
        ...fakeLocalHost.status,
        host: new HostInfo({
          hostId: HostId.make("host-1"),
          hostname: "studio",
          platform: "darwin-arm64",
          daemonVersion: "0.14.0",
          homeDir: "/Users/dev",
          startedAt: "2026-12-16T10:00:00.000Z",
        }),
      },
    };

    expect(saveableHost(relayHost, "file")).toBeNull();
    standInBridge(makeBridge());
    expect(saveableHost(relayHost, "file")).toBe(HostId.make("host-1"));
  });
});
