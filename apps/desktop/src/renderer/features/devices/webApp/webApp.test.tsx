import "../../../test/dom.testing.ts";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Toaster } from "@polaris/ui";
import { LinkedDeviceId } from "@polaris/protocol";
import { createStore } from "zustand/vanilla";
import type { HostView } from "../../../../shared/api.ts";
import type { LinkedDeviceView } from "../../../../shared/linkedDevicesContract.ts";
import type { WebAppAnnouncementView } from "../../../../shared/webAppAccessContract.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { resetWebAppAccess } from "../../settings/webAppAccess/index.tsx";
import { DeviceRow } from "../DeviceRow.tsx";
import { route } from "../fixture.testing.ts";
import { type DeviceSummary, devicesOf, type HostRelay } from "../model.ts";
import { browserCaption, browserUnlinkConsequence } from "./model.ts";
import { setHostWebApp } from "./store.ts";
import { setUserAccess } from "../../userAccess/store.ts";
import { resetWebAppWatcher, WebAppWatcher } from "./Watcher.tsx";

let fake: FakeBridge;

beforeEach(() => {
  resetWebAppWatcher();
  resetWebAppAccess();
  fake = installFakeBridge();
});

afterEach(() => {
  act(() => setUserAccess("studio", null));
  // Dismissed while the Toaster is still mounted, so no toast carries into the next test.
  act(() => resetWebAppWatcher());
  cleanup();
  standInBridge(null);
});

const NOW = Date.parse("2026-12-16T09:45:00");

const ACCOUNT = {
  issuer: "https://auth.polaris.lux.dev",
  personId: "p1",
  login: "rvale",
  name: "Rowan Vale",
};

const SAFARI_KEY = "s".repeat(43);

const browser = (id: string, overrides: Partial<LinkedDeviceView> = {}): LinkedDeviceView =>
  // SAFETY: a fixture in the wire shape; ids and keys are as the Daemon sends them.
  ({
    id: LinkedDeviceId.make(id),
    name: "Safari, macOS",
    relayAddress: "r".repeat(43),
    noiseKey: SAFARI_KEY,
    createdAt: "2026-12-16T09:41:00",
    lastUsedAt: "2026-12-16T09:44:30",
    unlinkedAt: null,
    kind: "web-app",
    expiresAt: "2026-12-30T09:44:30",
    ...overrides,
  }) as LinkedDeviceView;

const admitted = (id: string, device: LinkedDeviceView): WebAppAnnouncementView =>
  // SAFETY: the wire shape of a BrowserAdmitted announcement, its tag set by the entry below.
  Object.fromEntries([
    ["_tag", "BrowserAdmitted"],
    ["id", id],
    ["account", ACCOUNT],
    ["at", "2026-12-16T09:41:00"],
    ["device", device],
  ]) as WebAppAnnouncementView;

const host = (key: string, label: string, enrols = false): HostView => {
  const base = hostView(key);
  const capabilities = ["linked-devices", "web-app-access"] as const;

  // SAFETY: the test names capabilities as the Daemon announces them.
  return {
    ...base,
    label,
    status: {
      ...base.status,
      capabilities: enrols ? [...capabilities, "user-access.enrolment" as const] : capabilities,
      epoch: 1,
    },
  };
};

const STUDIO = host("studio", "Mac Studio");

/** Mac Studio on a Daemon that enrols desktop apps: acting there needs user access. */
const ENROLLING = host("studio", "Mac Studio", true);

const access = (standing: "held" | "none") =>
  act(() => setUserAccess("studio", { standing, code: null, enrolled: [], requests: [] }));

const BUILD = host("build", "build-box");

const watch = (hosts: ReadonlyArray<HostView>) => {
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
      <WebAppWatcher />
      <Toaster />
    </AppProvider>
  );

  return navigation;
};

/** A button on a toast still up: sonner keeps earlier tests' toasts until they finish leaving. */
const liveButton = (name: string) =>
  waitFor(() => {
    const live = screen
      .getAllByRole("button", { name })
      .filter((b) => b.closest("[data-sonner-toast]")?.getAttribute("data-removed") !== "true");

    expect(live).toHaveLength(1);

    // SAFETY: the length check above holds exactly one button.
    return live[0] as HTMLElement;
  });

const push = (hostKey: string, items: ReadonlyArray<WebAppAnnouncementView>) => {
  const feed = fake.feeds("webAppAccess.announcements").find((f) => f.input.hostKey === hostKey);

  if (feed === undefined) throw new Error(`no announcements feed for ${hostKey}`);
  act(() => feed.listener.items([items]));
};

describe("a new Web App browser", () => {
  test("one toast names the browser, its Account and every Host that admitted it", async () => {
    watch([STUDIO, BUILD]);
    push("studio", [admitted("an-1", browser("d1"))]);
    push("build", [admitted("an-2", browser("d2"))]);

    await screen.findByText("Web App signed in: Safari, macOS");
    expect(screen.getAllByText("Web App signed in: Safari, macOS")).toHaveLength(1);
    expect(
      screen.getByText("@rvale can now open Mac Studio and build-box from it. Not you? Unlink it.")
    ).toBeTruthy();
  });

  test("Unlink unlinks it on each Host that admitted it, then acknowledges there", async () => {
    watch([STUDIO, BUILD]);
    push("studio", [admitted("an-1", browser("d1"))]);
    push("build", [admitted("an-2", browser("d2"))]);

    const unlink = await liveButton("Unlink");
    act(() => unlink.click());

    await waitFor(() => expect(fake.sent("webAppAccess.acknowledge")).toHaveLength(2));
    expect(fake.sent("devices.unlink")).toEqual([
      { hostKey: "studio", id: LinkedDeviceId.make("d1") },
      { hostKey: "build", id: LinkedDeviceId.make("d2") },
    ]);
    expect(fake.sent("webAppAccess.acknowledge")).toEqual([
      { hostKey: "studio", id: "an-1" },
      { hostKey: "build", id: "an-2" },
    ]);
  });

  test("an Unlink a Host refuses is not acknowledged there, so it stays announced", async () => {
    fake.answer("devices.unlink", ({ hostKey }) =>
      hostKey === "build"
        ? { ok: false, error: { code: "NotConnected", message: "away" } }
        : { ok: true, value: browser("d1", { unlinkedAt: "2026-12-16T09:46:00" }) }
    );
    watch([STUDIO, BUILD]);
    push("studio", [admitted("an-1", browser("d1"))]);
    push("build", [admitted("an-2", browser("d2"))]);

    const unlink = await liveButton("Unlink");
    act(() => unlink.click());

    await waitFor(() => expect(fake.sent("webAppAccess.acknowledge")).toHaveLength(1));
    expect(fake.sent("webAppAccess.acknowledge")).toEqual([{ hostKey: "studio", id: "an-1" }]);
  });

  /** The live toast's text: earlier tests' toasts may still be leaving. */
  const liveToast = (title: string) =>
    waitFor(() => {
      const live = screen
        .getAllByText(title)
        .map((t) => t.closest("[data-sonner-toast]"))
        .filter((t) => t !== null && t.getAttribute("data-removed") !== "true");

      expect(live).toHaveLength(1);

      return live[0]?.textContent ?? "";
    });

  test("an Unlink its only Host refuses is shown again with why, and a replay doesn't hide it", async () => {
    fake.answer("devices.unlink", () => ({
      ok: false,
      error: { code: "NotConnected", message: "relay away" },
    }));
    watch([STUDIO]);
    push("studio", [admitted("an-1", browser("d1"))]);

    const unlink = await liveButton("Unlink");
    act(() => unlink.click());

    await waitFor(async () =>
      expect(await liveToast("Web App signed in: Safari, macOS")).toContain(
        "Couldn't unlink it on Mac Studio (relay away): it is still linked there."
      )
    );

    push("studio", [admitted("an-1", browser("d1"))]);

    expect(await liveToast("Web App signed in: Safari, macOS")).toContain("relay away");
    expect(fake.sent("webAppAccess.acknowledge")).toEqual([]);
    expect(await liveButton("Unlink")).toBeTruthy();
  });

  test("a refused acknowledgement is shown again", async () => {
    fake.answer("webAppAccess.acknowledge", () => ({
      ok: false,
      error: { code: "Failed", message: "busy" },
    }));
    watch([STUDIO]);
    push("studio", [admitted("an-1", browser("d1"))]);

    const open = await liveButton("Open devices");
    act(() => open.click());

    await waitFor(async () =>
      expect(await liveToast("Web App signed in: Safari, macOS")).toContain(
        "Couldn't mark it seen on Mac Studio. Try again."
      )
    );
  });

  /** The live toast's message, under its title. */
  const liveMessage = (title: string) =>
    waitFor(() => {
      const live = screen
        .getAllByText(title)
        .filter((t) => t.closest("[data-sonner-toast]")?.getAttribute("data-removed") !== "true");

      expect(live).toHaveLength(1);

      return live[0]?.nextElementSibling?.textContent ?? "";
    });

  /** Unlink buttons on toasts still up. */
  const liveUnlinks = () =>
    screen
      .queryAllByRole("button", { name: "Unlink" })
      .filter((b) => b.closest("[data-sonner-toast]")?.getAttribute("data-removed") !== "true");

  const settled = () => act(async () => await new Promise((r) => setTimeout(r, 50)));

  test("without user access on its Host it offers no Unlink, acknowledges nothing, says why and stays", async () => {
    access("none");
    watch([ENROLLING]);
    push("studio", [admitted("an-1", browser("d1"))]);

    expect(await liveToast("Web App signed in: Safari, macOS")).toContain(
      "This Desktop App needs user access on Mac Studio to unlink it or mark it seen. You can also unlink it from the Mobile App."
    );
    expect(liveUnlinks()).toHaveLength(0);

    const open = await liveButton("Open devices");
    act(() => open.click());
    await settled();

    expect(fake.sent("webAppAccess.acknowledge")).toEqual([]);
    expect(await liveToast("Web App signed in: Safari, macOS")).toContain("needs user access");
  });

  test("user access not yet answered is not held: no Unlink or acknowledgement until it is", async () => {
    watch([ENROLLING]);
    push("studio", [admitted("an-1", browser("d1"))]);

    expect(await liveToast("Web App signed in: Safari, macOS")).toContain(
      "Checking this Desktop App's user access on Mac Studio."
    );
    expect(liveUnlinks()).toHaveLength(0);

    const open = await liveButton("Open devices");
    act(() => open.click());
    await settled();
    expect(fake.sent("webAppAccess.acknowledge")).toEqual([]);

    access("held");

    expect(await liveButton("Unlink")).toBeTruthy();
    expect(await liveToast("Web App signed in: Safari, macOS")).not.toContain("Checking");
  });

  test("a refusal on one Host keeps the notice up, its reason first, after the other Host clears", async () => {
    fake.answer("devices.unlink", ({ hostKey }) =>
      hostKey === "build"
        ? { ok: false, error: { code: "NotConnected", message: "away" } }
        : { ok: true, value: browser("d1", { unlinkedAt: "2026-12-16T09:46:00" }) }
    );
    watch([STUDIO, BUILD]);
    push("studio", [admitted("an-1", browser("d1"))]);
    push("build", [admitted("an-2", browser("d2"))]);

    act(() => void liveButton("Unlink").then((b) => b.click()));
    await waitFor(() => expect(fake.sent("webAppAccess.acknowledge")).toHaveLength(1));

    // Mac Studio's acknowledgement lands: its feed clears while build-box still announces it.
    push("studio", []);
    await settled();

    const text = await liveMessage("Web App signed in: Safari, macOS");

    expect(text).toStartWith("Couldn't unlink it on build-box (away): it is still linked there.");
    expect(text).toContain("@rvale can now open build-box from it.");
    expect(await liveButton("Unlink")).toBeTruthy();
  });

  test("a refused acknowledgement keeps its toast up and replays don't hide the reason", async () => {
    fake.answer("webAppAccess.acknowledge", () => ({
      ok: false,
      error: { code: "Failed", message: "busy" },
    }));
    watch([STUDIO]);
    push("studio", [admitted("an-1", browser("d1"))]);

    act(() => void liveButton("Open devices").then((b) => b.click()));
    await waitFor(async () =>
      expect(await liveMessage("Web App signed in: Safari, macOS")).toStartWith(
        "Couldn't mark it seen on Mac Studio. Try again."
      )
    );

    push("studio", [admitted("an-1", browser("d1"))]);
    await settled();

    expect(await liveToast("Web App signed in: Safari, macOS")).toContain("Try again.");
  });

  test("Open devices opens Settings → Devices and acknowledges it", async () => {
    const navigation = watch([STUDIO]);
    push("studio", [admitted("an-1", browser("d1"))]);

    const open = await liveButton("Open devices");
    act(() => open.click());

    expect(navigation.store.getState().settings?.section).toBe("devices");
    await waitFor(() =>
      expect(fake.sent("webAppAccess.acknowledge")).toEqual([{ hostKey: "studio", id: "an-1" }])
    );
  });

  test("acknowledged on another Client, its toast goes", async () => {
    watch([STUDIO]);
    push("studio", [admitted("an-1", browser("d1"))]);
    await screen.findByText("Web App signed in: Safari, macOS");

    push("studio", []);

    await waitFor(() => {
      const toast = screen
        .queryByText("Web App signed in: Safari, macOS")
        ?.closest("[data-sonner-toast]");

      expect(toast?.getAttribute("data-removed") ?? "true").toBe("true");
    });
  });

  test("a Host without web-app-access is not asked", () => {
    const old = hostView("old");

    watch([old]);

    expect(fake.feeds("webAppAccess.announcements")).toHaveLength(0);
  });
});

const ON = await route("on");

const ready = (
  key: string,
  label: string,
  devices: ReadonlyArray<LinkedDeviceView>
): HostRelay => ({
  key,
  label,
  kind: "ready",
  route: ON,
  devices,
});

describe("a Web App browser in Devices", () => {
  const summary = (hosts: ReadonlyArray<HostRelay>): DeviceSummary => {
    const found = devicesOf(hosts)[0];

    if (found === undefined) throw new Error("no device");

    return found;
  };

  test("is never offered to another Host: each Host admits a browser on its own", () => {
    const device = summary([
      ready("studio", "Mac Studio", [browser("d1")]),
      ready("build", "build-box", []),
    ]);

    expect(device.kind).toBe("web-app");
    expect(device.notShared).toEqual([]);
  });

  test("says when it signed in, where, and its expiry once unused a day", () => {
    const fresh = summary([ready("studio", "Mac Studio", [browser("d1")])]);

    expect(browserCaption(fresh, ["Mac Studio"], NOW)).toBe(
      "Signed in today 09:41 · on Mac Studio · last seen just now"
    );

    const idle = summary([
      ready("studio", "Mac Studio", [
        browser("d1", {
          createdAt: "2026-12-02T10:00:00",
          lastUsedAt: "2026-12-13T09:00:00",
          expiresAt: "2026-12-27T09:00:00",
        }),
      ]),
    ]);

    expect(browserCaption(idle, ["Mac Studio"], NOW)).toBe(
      "Signed in Dec 2 · on Mac Studio · last seen 3 days ago · expires Dec 27 if unused"
    );
  });

  test("Unlink says it cuts the browser off now and where to stop it signing in again", () => {
    expect(
      browserUnlinkConsequence({
        reaches: ["Mac Studio"],
        targets: [],
        checking: [],
        unseen: [],
        excluded: [],
      })
    ).toBe(
      "Unlinking cuts this browser off from Mac Studio now. To keep it from signing in again, revoke it in Account Settings."
    );
  });

  test("its row names the Account its Host is bound to, and is New only until acknowledged", async () => {
    fake.answer("webAppAccess.status", () => ({
      ok: true,
      value: {
        state: "on",
        connected: true,
        account: { ...ACCOUNT, serverLabel: "Polaris Cloud" },
        accountId: null,
      },
    }));

    const device = summary([ready("studio", "Mac Studio", [browser("d1")])]);
    const reach = { reaches: ["Mac Studio"], targets: [], checking: [], unseen: [], excluded: [] };

    const ui = render(
      <DeviceRow
        device={device}
        hostLabels={["Mac Studio"]}
        now={NOW}
        busy={null}
        reach={reach}
        onUnlink={() => undefined}
        onRetry={() => undefined}
      />
    );

    await ui.findByText("· Web App · signed in as @rvale");
    expect(ui.queryByTestId("device-new")).toBeNull();

    act(() =>
      setHostWebApp("studio", {
        label: "Mac Studio",
        announcements: [admitted("an-1", browser("d1"))],
      })
    );

    expect(ui.getByTestId("device-new")).toBeTruthy();

    act(() => setHostWebApp("studio", { label: "Mac Studio", announcements: [] }));

    expect(ui.queryByTestId("device-new")).toBeNull();
    expect(ui.getByText("· Web App · signed in as @rvale")).toBeTruthy();
  });

  test("Unlink never says a browser stays open on a Host it may not be linked on", () => {
    expect(
      browserUnlinkConsequence({
        reaches: ["Mac Studio"],
        targets: [],
        checking: [],
        unseen: ["build-box"],
        excluded: [],
      })
    ).toBe(
      "Unlinking cuts this browser off from Mac Studio now. build-box isn't connected to this app: if this browser is linked there, it stays open there until you unlink it from the Desktop App or Mobile App. To keep it from signing in again, revoke it in Account Settings."
    );
  });
});
