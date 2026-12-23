/** RW3S (ENG-1705): Settings → Sessions offers the Web App only what it can apply; the Desktop App keeps every card. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TooltipProvider } from "@polaris/ui";
import { type PolarisApi, WEB_CLIENT_CAPABILITIES } from "../../../desktop/src/shared/api.ts";
import { DEFAULT_SESSION_PREFS } from "../../../desktop/src/shared/sessionPrefs.ts";
import {
  polaris,
  rawBridge,
  standInBridge,
} from "../../../desktop/src/renderer/features/bridge.ts";
import {
  IdleCompactionPublisher,
  ScheduleTimeReaderPublisher,
  SuggestedRepliesPublisher,
  VisualsPublisher,
} from "../../../desktop/src/renderer/features/settings/index.ts";
import { resetIdleCompactionSync } from "../../../desktop/src/renderer/features/settings/idleCompactionSync.ts";
import { resetScheduleTimeReaderSync } from "../../../desktop/src/renderer/features/settings/scheduleTimeReaderSync.ts";
import {
  connectSettings,
  settingsStore,
} from "../../../desktop/src/renderer/features/settings/store.ts";
import { resetSuggestedRepliesSync } from "../../../desktop/src/renderer/features/settings/suggestedRepliesSync.ts";
import { SessionsPage } from "../../../desktop/src/renderer/features/settings/ui/SessionsPage.tsx";
import { resetVisualsSync } from "../../../desktop/src/renderer/features/settings/visualsSync.ts";
import { createCommandRegistry } from "../../../desktop/src/renderer/routes/commands.ts";
import { hostModel, hostView } from "../../../desktop/src/renderer/routes/fixtures.testing.ts";
import { createNavigation } from "../../../desktop/src/renderer/routes/navigation.ts";
import { AppProvider } from "../../../desktop/src/renderer/shell/hooks.ts";
import { connect } from "../../../desktop/src/renderer/store/store.ts";
import {
  type FakeBridge,
  installFakeBridge,
} from "../../../desktop/src/renderer/test/bridge.testing.ts";
import { webHostCapabilities } from "./classification.ts";
import { announced } from "./fakeHost.testing.ts";

type Client = "desktop" | "web";

/** Cards whose setting only reaches a Host through Desktop App RPCs. */
const HOST_CARDS = ["Suggested replies", "Schedule times", "Visuals", "Idle compaction"];

let fake: FakeBridge;

let disconnect: () => void;

beforeEach(() => {
  for (const reset of [
    resetIdleCompactionSync,
    resetScheduleTimeReaderSync,
    resetSuggestedRepliesSync,
    resetVisualsSync,
  ])
    reset();
});

afterEach(() => {
  cleanup();
  disconnect();
  settingsStore.setState(settingsStore.getInitialState(), true);
  standInBridge(null);
});

/** A production hello, as the renderer sees it on each Client: the Web App's is filtered. */
const mount = (client: Client) => {
  fake = installFakeBridge();
  const unread = { code: "Unsupported", message: "not in this test" } as const;

  for (const method of [
    "settings.get",
    "harness.availability",
    "sessions.autoArchive",
    "sessions.suggestedReplies",
    "sessions.idleCompaction",
    "schedules.hostSettings",
  ] as const)
    fake.refuse(method, unread);
  fake.answerOk("cache.get", []);
  fake.answerOk("sessions.visuals", { level: "rich" });
  const base = rawBridge();

  if (base === null) throw new Error("expected the fake bridge");

  const api: PolarisApi =
    client === "web" ? { ...base, capabilities: WEB_CLIENT_CAPABILITIES } : base;

  standInBridge(api);
  disconnect = connectSettings(polaris());
  settingsStore.setState({ version: "v1", sessions: DEFAULT_SESSION_PREFS });
  const host = hostView("mac");
  const capabilities = client === "web" ? webHostCapabilities(announced) : announced;

  const connection = connect(api);
  const { store } = connection;

  store.setState({
    hosts: [{ ...host, label: "Mac Studio", status: { ...host.status, capabilities } }],
    hostModels: { mac: hostModel([{ id: "polaris" }]) },
  });

  render(
    <AppProvider
      value={{
        connection,
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <TooltipProvider>
        <SessionsPage />
        <SuggestedRepliesPublisher />
        <IdleCompactionPublisher />
        <VisualsPublisher />
        <ScheduleTimeReaderPublisher />
      </TooltipProvider>
    </AppProvider>
  );
};

const hasCard = (title: string) =>
  screen.queryAllByRole("heading").some((h) => h.textContent?.startsWith(title)) ||
  screen.queryByRole("radiogroup", { name: title }) !== null;

const hostWrites = () =>
  fake.calls.filter(
    ([method]) => method.startsWith("sessions.") || method.startsWith("schedules.")
  );

describe("Settings → Sessions on each Client", () => {
  test("the Web App hides the settings Hosts can't take from it, and writes none", () => {
    mount("web");

    for (const title of HOST_CARDS) expect(hasCard(title)).toBe(false);
    expect(hasCard("Archive dormant sessions")).toBe(false);
    expect(screen.queryByRole("switch", { name: /Quiet my phone/ })).toBeNull();
    expect(screen.getByText("This browser")).toBeTruthy();
    expect(screen.queryByText(/archive and setup per host/)).toBeNull();
    // What the browser applies itself stays.
    expect(hasCard("New sessions")).toBe(true);

    // Only Electron main posts OS alerts: no switches, count, duration or OS footer.
    expect(screen.queryByText("Muted while viewing that session")).toBeNull();

    for (const name of [/When a session needs you/, /When a turn finishes/])
      expect(screen.queryByRole("switch", { name })).toBeNull();

    expect(screen.queryByRole("checkbox", { name: /Only turns longer than/ })).toBeNull();
    expect(screen.queryByText(/notifications on/)).toBeNull();
    expect(screen.queryByText(/your phone has its own switches/)).toBeNull();
    expect(screen.getByRole("switch", { name: "Open output on a turn's first edit" })).toBeTruthy();

    // A publisher reads the Host in the effect that starts it, so `act` has run every one.
    act(() => {
      fireEvent.click(screen.getByRole("switch", { name: "Advanced view" }));
    });

    expect(fake.sent("settings.setSessions")).toEqual([{ patch: { advancedView: true } }]);
    expect(hostWrites()).toEqual([]);
  });

  test("the Desktop App keeps every card, and a change reaches the Host", async () => {
    mount("desktop");

    for (const title of [...HOST_CARDS, "Archive dormant sessions"])
      expect(hasCard(title)).toBe(true);
    expect(screen.getByRole("switch", { name: /Quiet my phone/ })).toBeTruthy();
    expect(screen.getByText("This Mac · archive and setup per host")).toBeTruthy();
    expect(screen.getByText("4 of 5 notifications on")).toBeTruthy();
    expect(screen.getByRole("switch", { name: /When a session needs you/ })).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: /Only turns longer than/ })).toBeTruthy();
    expect(screen.getByText(/notifications · your phone has its own switches/)).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole("radio", { name: /Simple/ }));
      await Bun.sleep(0);
    });

    expect(fake.sent("sessions.setVisuals")).toContainEqual({
      hostKey: "mac",
      settings: { level: "simple" },
    });
  });
});
