/** RWN (ENG-1705): Desktop App-only features stay unreachable in the Web App, and unchanged on the desktop. */
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, renderHook } from "@testing-library/react";
import { TooltipProvider } from "@polaris/ui";
import type { ReactElement } from "react";
import {
  type PolarisApi,
  WEB_CLIENT_CAPABILITIES,
  type HostView,
} from "../../../desktop/src/shared/api.ts";
import { clientPlatform, pinTestPlatform } from "../../../desktop/src/shared/platform.ts";
import { rawBridge, standInBridge } from "../../../desktop/src/renderer/features/bridge.ts";
import { installFakeBridge } from "../../../desktop/src/renderer/test/bridge.testing.ts";
import { AppProvider } from "../../../desktop/src/renderer/shell/hooks.ts";
import { connect } from "../../../desktop/src/renderer/store/store.ts";
import { createNavigation } from "../../../desktop/src/renderer/routes/navigation.ts";
import { createCommandRegistry } from "../../../desktop/src/renderer/routes/commands.ts";
import { settingsCommands } from "../../../desktop/src/renderer/features/settings/actions.ts";
import { SettingsPage } from "../../../desktop/src/renderer/features/settings/ui/SettingsPage.tsx";
import { HostStateNote } from "../../../desktop/src/renderer/shell/HostState.tsx";
import {
  HostAwayPanel,
  NoRoutes,
} from "../../../desktop/src/renderer/features/exposure/ui/States.tsx";
import { HostAwayPanel as VulnerabilitiesAway } from "../../../desktop/src/renderer/features/vulnerabilities/ui/States.tsx";
import { useInEdit } from "../../../desktop/src/renderer/app/Shell.tsx";
import {
  loadClientTelemetry,
  useClientTelemetry,
} from "../../../desktop/src/renderer/features/settings/telemetry/data.ts";
import { LivePeek } from "../../../desktop/src/renderer/features/constellation/ui/peek.tsx";
import { BrowserLink } from "../../../desktop/src/renderer/features/session/ui/markdown/BrowserLink.tsx";
import { EditorPlaceProvider } from "../../../desktop/src/renderer/features/editor-links/index.ts";
import { ComposerMenu } from "../../../desktop/src/renderer/features/session/ui/ComposerMenu.tsx";
import { workspaceCopyTarget } from "../../../desktop/src/renderer/features/attachments/copyTarget.ts";
import {
  forgetSharedView,
  refreshSharedSessions,
  resetSharedSessions,
  useSharedView,
} from "../../../desktop/src/renderer/features/sharing/data/feeds.ts";
import { createOnboarding } from "../../../desktop/src/renderer/features/onboarding/onboarding.ts";
import { presetCaption } from "../../../desktop/src/renderer/features/settings/model/views.ts";
import { SessionId, WorkspaceId } from "@polaris/protocol";
import { browserPlatform } from "./platform.ts";

type Client = "desktop" | "web";

const install = (client: Client) => {
  const fake = installFakeBridge();

  fake.answerOk("cache.get", []);
  const base = rawBridge();

  if (base === null) throw new Error("expected the fake bridge");

  const api: PolarisApi =
    client === "web" ? { ...base, capabilities: WEB_CLIENT_CAPABILITIES } : base;

  standInBridge(api);

  return { fake, api };
};

const shell = (api: PolarisApi) => {
  const connection = connect(api);
  const navigation = createNavigation({ app: connection.store, storage: null });
  const commands = createCommandRegistry();

  return { connection, navigation, commands };
};

const mount = (api: PolarisApi, ui: ReactElement) => {
  const value = shell(api);

  return {
    ...value,
    view: render(
      <AppProvider value={value}>
        <TooltipProvider>{ui}</TooltipProvider>
      </AppProvider>
    ),
  };
};

const needsAttention: HostView = {
  key: "h1",
  label: "Alpha Studio",
  colour: null,
  alias: null,
  kind: "relay",
  proofHarness: false,
  status: {
    state: "needs-attention",
    failure: null,
    attempt: 0,
    since: 0,
    nextAttemptAt: null,
    host: null,
    capabilities: [],
    epoch: 1,
    latencyMs: null,
    lastSeenAt: null,
  },
};

afterEach(() => {
  cleanup();
  standInBridge(null);
  pinTestPlatform("darwin");
});

const both = [["desktop", true] as const, ["web", false] as const];

describe("1: hidden Settings sections and updates", () => {
  test.each(both)("on the %s, hidden commands are enabled: %p", (client, shown) => {
    const { api } = install(client);
    const { navigation } = shell(api);
    const commands = createCommandRegistry();

    commands.register(settingsCommands(navigation.actions));

    for (const id of [
      "settings.hosts",
      "settings.github",
      "settings.account",
      "settings.editor",
      "updates.check",
      "github.addAccount",
    ] as const)
      expect([id, commands.enabled(id)]).toEqual([id, shown]);

    expect(commands.enabled("settings.appearance")).toBe(true);
  });

  test.each([
    ["desktop", "hosts"],
    ["web", "about"],
  ] as const)("a Hosts route on the %s shows %s", (client, section) => {
    const { api } = install(client);
    const { view } = mount(api, <SettingsPage route={{ section: "hosts", adding: false }} />);

    expect(view.container.querySelector("[data-section]")?.getAttribute("data-section")).toBe(
      section
    );
  });
});

describe("2: Hosts settings buttons", () => {
  test.each(both)("on the %s, they are shown: %p", (client, shown) => {
    const { api } = install(client);
    const note = mount(api, <HostStateNote host={needsAttention} />).view;

    expect(note.queryByText("Fix in Settings") !== null).toBe(shown);
    cleanup();

    for (const Away of [HostAwayPanel, VulnerabilitiesAway]) {
      const away = render(
        <Away
          connection="needs-attention"
          host="Alpha Studio"
          workspace="atlas"
          onReconnect={() => undefined}
          onHostsSettings={() => undefined}
        />
      );

      expect(away.queryByText("Hosts settings") !== null).toBe(shown);
      expect(away.queryByText("Reconnect")).not.toBeNull();
      cleanup();
    }
  });
});

describe("3: the Client's OS", () => {
  test("the renderer reads the installed bridge's platform", () => {
    const { api } = install("web");

    pinTestPlatform(null);
    standInBridge({ ...api, platform: "win32" });
    expect(clientPlatform()).toBe("win32");
  });

  test.each([
    [{ userAgentData: { platform: "macOS" } }, "darwin"],
    [{ platform: "MacIntel" }, "darwin"],
    [{ platform: "iPad" }, "darwin"],
    [{ platform: "Win32" }, "win32"],
    [{ platform: "Linux x86_64" }, "linux"],
    [undefined, "linux"],
  ] as const)("navigator %o is %s", (nav, platform) => {
    expect(browserPlatform(nav)).toBe(platform);
  });
});

describe("5: this app's Product telemetry", () => {
  test.each([
    ["desktop", 1, 1],
    ["web", 0, 0],
  ] as const)("on the %s: %i row, %i status reads", async (client, rows, reads) => {
    const { api, fake } = install(client);
    const value = shell(api);

    fake.refuse("telemetry.client.status", { code: "Off", message: "off" });

    const { result } = renderHook(() => useClientTelemetry(), {
      wrapper: ({ children }) => <AppProvider value={value}>{children}</AppProvider>,
    });

    await loadClientTelemetry();
    expect(result.current.length).toBe(rows);
    expect(fake.sent("telemetry.client.status").length).toBe(reads);
  });
});

describe("6: the Editor", () => {
  test.each(both)("on the %s, Edit is on stage after setMode: %p", (client, shown) => {
    const { api } = install(client);
    const value = shell(api);

    value.navigation.actions.setMode("edit");

    const { result } = renderHook(() => useInEdit(), {
      wrapper: ({ children }) => <AppProvider value={value}>{children}</AppProvider>,
    });

    expect(result.current).toBe(shown);
  });

  test.each(both)("on the %s, a Service's Open in Edit is shown: %p", (client, shown) => {
    install(client);

    const view = render(
      <NoRoutes
        service={{
          id: "api",
          name: "api",
          kind: "api",
          frameworks: [],
          dockerfile: null,
          origin: null,
          originSource: null,
          originVariable: "api.origin",
          routes: [],
          incomplete: [],
          probedAt: null,
        }}
        onOpenFolder={() => undefined}
      />
    );

    expect(view.queryByText(/in Edit/) !== null).toBe(shown);
  });
});

describe("7: computer use previews", () => {
  test("the Web App opens no live peek", () => {
    const { api } = install("web");

    mount(
      api,
      <LivePeek
        hostKey="h1"
        sessionId="s1"
        run={{
          id: "r1",
          items: [],
          app: null,
          appName: "Notes",
          window: null,
          running: true,
          doing: "clicking",
          actions: 0,
          failure: null,
        }}
        open
        onOpenChange={() => undefined}
      >
        <button type="button">row</button>
      </LivePeek>
    );

    expect(document.querySelector("[data-testid='live-peek']")).toBeNull();
  });
});

describe("8: localhost links", () => {
  test.each([
    ["desktop", true],
    ["web", false],
  ] as const)("on the %s, the session's Browser takes them: %p", (client, browser) => {
    const { api } = install(client);

    const { view } = mount(
      api,
      <EditorPlaceProvider
        value={{
          hostKey: "h1",
          root: "/repo",
          workspaceId: WorkspaceId.make("w1"),
          sessionId: SessionId.make("s1"),
        }}
      >
        <BrowserLink url="http://localhost:3000">the app</BrowserLink>
      </EditorPlaceProvider>
    );

    const link = view.getByText("the app");

    expect(link.getAttribute("data-testid") === "browser-link").toBe(browser);
    expect(link.getAttribute("target")).toBe(browser ? null : "_blank");
  });
});

describe("9: the composer's context menu", () => {
  test.each(both)("on the %s, Polaris's own menu opens: %p", async (client, own) => {
    install(client);

    const view = render(
      <ComposerMenu onFiles={undefined}>
        <textarea aria-label="draft" />
      </ComposerMenu>
    );

    await act(async () => void fireEvent.contextMenu(view.getByLabelText("draft")));
    expect(document.querySelector("[data-testid='composer-menu']") !== null).toBe(own);
  });
});

describe("10: ⌥-drop copies", () => {
  test.each(both)("on the %s, a copy target exists: %p", (client, copies) => {
    install(client);
    expect(workspaceCopyTarget("/repo", "~/repo") !== null).toBe(copies);
  });
});

describe("14: hidden calls on mount", () => {
  test.each([
    ["desktop", 1],
    ["web", 0],
  ] as const)("on the %s, sharing reads %i times", async (client, times) => {
    const { fake } = install(client);

    forgetSharedView();
    resetSharedSessions();
    renderHook(() => useSharedView());
    await refreshSharedSessions("h1", 1);

    expect(fake.feeds("sharing.withMe").length).toBe(times);
    expect(fake.sent("sharing.sharedSessions").length).toBe(times);
    forgetSharedView();
  });

  test.each([
    ["desktop", 1],
    ["web", 0],
  ] as const)("on the %s, onboarding scans %i times", (client, times) => {
    const { api, fake } = install(client);

    fake.refuse("settings.get", { code: "Unreadable", message: "unreadable" });
    createOnboarding({ api, store: connect(api).store });
    expect(fake.sent("onboarding.found").length).toBe(times);
  });

  test.each(both)("on the %s, Full-stack lists the Editor: %p", (client, editor) => {
    install(client);
    expect(presetCaption("full-stack").includes("Editor")).toBe(editor);
  });
});
