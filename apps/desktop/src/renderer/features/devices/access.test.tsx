import "../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { LinkedDeviceView } from "../../../shared/linkedDevicesContract.ts";
import type { UserAccessView } from "../../../shared/userAccessContract.ts";
import { type FakeBridge, installFakeBridge } from "../../test/bridge.testing.ts";
import { standInBridge } from "../bridge.ts";
import { resetWebAppAccess } from "../settings/webAppAccess/index.tsx";
import { setUserAccess } from "../userAccess/store.ts";
import { DeviceRow } from "./DeviceRow.tsx";
import { Devices } from "./DevicesPage.tsx";
import { host, noiseKey, phone, route } from "./fixture.testing.ts";
import { devicesOf, type HostAccess, type HostRelay, unlinkHeld, unlinkReachOf } from "./model.ts";

let fake: FakeBridge;

beforeEach(() => {
  resetWebAppAccess();
  fake = installFakeBridge();
});

afterEach(() => {
  act(() => {
    setUserAccess("studio", null);
    setUserAccess("pi", null);
  });
  cleanup();
  standInBridge(null);
});

const standing = (s: UserAccessView["standing"]): UserAccessView => ({
  standing: s,
  code: null,
  enrolled: [],
  requests: [],
});

const ENROLS = ["linked-devices", "user-access.enrolment"] as const;

const SAFARI = noiseKey();

const safari = (over: Partial<LinkedDeviceView> = {}) =>
  phone({
    noiseKey: SAFARI,
    name: "Safari, macOS",
    kind: "web-app",
    expiresAt: "2026-12-30T09:44:30.000Z",
    ...over,
  });

const ON = await route("on");

const ready = (key: string, label: string, devices: ReadonlyArray<LinkedDeviceView>) =>
  ({ key, label, kind: "ready", route: ON, devices }) satisfies HostRelay;

const RELAYS = [
  ready("studio", "Mac Studio", [await safari()]),
  ready("pi", "Raspberry Pi 4", [await safari()]),
];

const BROWSER = devicesOf(RELAYS)[0];

if (BROWSER === undefined) throw new Error("no browser");

describe("a browser's Unlink and user access", () => {
  const browser = BROWSER;

  test.each<[HostAccess, HostAccess, Array<string>, string | null]>([
    ["held", "open", ["studio", "pi"], null],
    ["held", "missing", ["studio"], null],
    ["unknown", "held", ["pi"], "Checking Mac Studio…"],
    [
      "missing",
      "missing",
      [],
      "This Desktop App needs user access on Mac Studio and Raspberry Pi 4 to unlink it or mark it seen. You can also unlink it from the Mobile App.",
    ],
  ])("studio %s, pi %s: it goes to %j, held by %j", (studio, pi, targets, held) => {
    const reach = unlinkReachOf(RELAYS, browser, (key) => (key === "studio" ? studio : pi));

    expect(reach.targets.map((t) => t.hostKey)).toEqual(targets);
    expect(unlinkHeld(reach)).toBe(held);
  });

  test("an app's Unlink is not held by user access", () => {
    const app = { ...browser, kind: "app" as const };
    const reach = unlinkReachOf(RELAYS, app, () => "unknown");

    expect(reach.targets.map((t) => t.hostKey)).toEqual(["studio", "pi"]);
    expect(unlinkHeld(reach)).toBeNull();
  });
});

describe("Settings → Devices gates a browser's Unlink per Host", () => {
  const HOSTS = [
    host("studio", "Mac Studio", "connected", ENROLS),
    host("pi", "Raspberry Pi 4", "connected", ENROLS),
  ];

  const answerBoth = async () => {
    const ids = { studio: await safari(), pi: await safari() };

    fake.answerOk("relayRoute.status", ON);
    fake.answer("devices.list", ({ hostKey }) => ({
      ok: true,
      value: [hostKey === "studio" ? ids.studio : ids.pi],
    }));
    fake.answer("devices.unlink", ({ hostKey }) => ({
      ok: true,
      value: hostKey === "studio" ? ids.studio : ids.pi,
    }));

    return ids;
  };

  const row = async () => {
    const view = within(render(<Devices hosts={HOSTS} onOpenHosts={() => undefined} />).container);

    return within(await view.findByTestId("device-row"));
  };

  test("unknown access holds Unlink until it answers; it is never taken as held", async () => {
    await answerBoth();
    act(() => setUserAccess("pi", standing("held")));
    const r = await row();

    await r.findByText(/Checking Mac Studio…/);
    expect(r.getByRole("button", { name: "Unlink" }).hasAttribute("disabled")).toBe(true);

    act(() => setUserAccess("studio", standing("held")));

    await waitFor(() =>
      expect(r.getByRole("button", { name: "Unlink" }).hasAttribute("disabled")).toBe(false)
    );
  });

  test("Unlink goes only where this app holds user access, and names the Host it leaves", async () => {
    const ids = await answerBoth();
    act(() => {
      setUserAccess("studio", standing("held"));
      setUserAccess("pi", standing("none"));
    });
    const r = await row();

    await waitFor(() =>
      expect(r.getByRole("button", { name: "Unlink" }).hasAttribute("disabled")).toBe(false)
    );
    fireEvent.click(r.getByRole("button", { name: "Unlink" }));

    expect(
      r.getByText(
        "Unlinking cuts this browser off from Mac Studio now. It stays open on Raspberry Pi 4: this Desktop App needs user access there to unlink it. You can also unlink it from the Mobile App. To keep it from signing in again, revoke it in Account Settings."
      )
    ).toBeTruthy();

    fireEvent.click(r.getByRole("button", { name: "Unlink Safari, macOS" }));

    await waitFor(() =>
      expect(fake.sent("devices.unlink")).toEqual([{ hostKey: "studio", id: ids.studio.id }])
    );
  });
});

describe("a browser's bound Account", () => {
  const status = (login: string) => ({
    ok: true as const,
    value: {
      state: "on" as const,
      connected: true,
      account: {
        issuer: "https://auth.example",
        personId: "p1",
        login,
        name: "Synthetic",
        serverLabel: "Polaris Cloud",
      },
      accountId: null,
    },
  });

  const rowOf = async (refresh: string) => {
    const device = devicesOf([ready("studio", "Mac Studio", [await safari()])])[0];

    if (device === undefined) throw new Error("no device");
    const reach = unlinkReachOf([], device);

    return (
      <DeviceRow
        device={device}
        hostLabels={["Mac Studio"]}
        now={Date.parse("2026-12-16T09:45:00Z")}
        busy={null}
        reach={reach}
        refresh={refresh}
        onUnlink={() => undefined}
        onRetry={() => undefined}
      />
    );
  };

  test("is read again on each visit, so a rebind shows", async () => {
    let login = "rvale";
    fake.answer("webAppAccess.status", () => status(login));

    const first = render(await rowOf("a"));
    await first.findByText("· Web App · signed in as @rvale");
    first.unmount();

    login = "ops";
    const second = render(await rowOf("a"));

    await second.findByText("· Web App · signed in as @ops");
  });

  test("is read again when its links or their connections change", async () => {
    let login = "rvale";
    fake.answer("webAppAccess.status", () => status(login));

    const ui = render(await rowOf("studio:d1:1"));
    await ui.findByText("· Web App · signed in as @rvale");

    login = "ops";
    ui.rerender(await rowOf("studio:d1:2"));

    await ui.findByText("· Web App · signed in as @ops");
  });
});
