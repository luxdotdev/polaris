import "../../test/dom.testing.ts";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { LinkedDeviceView } from "../../../shared/linkedDevicesContract.ts";
import type { UserAccessView } from "../../../shared/userAccessContract.ts";
import { type FakeBridge, installFakeBridge } from "../../test/bridge.testing.ts";
import { standInBridge } from "../bridge.ts";
import {
  resetWebAppAccess,
  useWebAppAccess,
  WebAppAccess,
} from "../settings/webAppAccess/index.tsx";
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
  resetWebAppAccess();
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

const safariLink = await safari();

const ready = (key: string, label: string, devices: ReadonlyArray<LinkedDeviceView>) =>
  ({ key, label, kind: "ready", route: ON, devices }) satisfies HostRelay;

const RELAYS = [
  ready("studio", "Vega Studio", [await safari()]),
  ready("pi", "Raspberry Pi 4", [await safari()]),
];

const BROWSER = devicesOf(RELAYS)[0];

if (BROWSER === undefined) throw new Error("no browser");

describe("a browser's Unlink and user access", () => {
  const browser = BROWSER;

  test.each<[HostAccess, HostAccess, Array<string>, string | null]>([
    ["held", "open", ["studio", "pi"], null],
    ["held", "missing", ["studio"], null],
    ["unknown", "held", ["pi"], "Checking Vega Studio…"],
    [
      "missing",
      "missing",
      [],
      "This Desktop App needs user access on Vega Studio and Raspberry Pi 4 to unlink it or mark it seen. You can also unlink it from the Mobile App.",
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
    host("studio", "Vega Studio", "connected", ENROLS),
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

    await r.findByText(/Checking Vega Studio…/);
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
        "Unlinking cuts this browser off from Vega Studio now. It stays open on Raspberry Pi 4: this Desktop App needs user access there to unlink it. You can also unlink it from the Mobile App. To keep it from signing in again, revoke it in Account Settings."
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

  test("a new connection supersedes a pending Host read without leaving the page", async () => {
    setUserAccess("studio", standing("held"));
    const first = Promise.withResolvers<ReturnType<typeof status>>();
    fake.answer("webAppAccess.status", () => first.promise);

    const ui = renderHook((epoch) => useWebAppAccess("studio", true, undefined, true, epoch), {
      initialProps: 1,
    });

    fake.answer("webAppAccess.status", () => status("ops"));
    await act(async () => ui.rerender(2));
    await act(async () => first.resolve(status("rvale")));
    expect(ui.result.current.phase).toMatchObject({
      kind: "on",
      view: { account: { login: "ops" } },
    });
    expect(ui.result.current.busy).toBe(false);
  });

  test("a transport failure offers Retry instead of a live switch", async () => {
    fake.answer("webAppAccess.status", () => Promise.reject(new Error("disconnected")));
    const ui = render(<WebAppAccess hostKey="studio" hostLabel="Vega Studio" online />);
    await ui.findByRole("button", { name: "Retry" });
    expect(ui.getByRole("switch").hasAttribute("disabled")).toBe(true);
    expect(ui.container.textContent).toContain("disconnected");
  });

  test("Devices cannot confirm the Host switch on return, even if the new read fails", async () => {
    setUserAccess("studio", standing("held"));
    fake.answerOk("relayRoute.status", ON);
    fake.answerOk("devices.list", [await safari()]);
    fake.answer("webAppAccess.status", () => status("rvale"));
    const page = <WebAppAccess hostKey="studio" hostLabel="Vega Studio" online />;
    const ui = render(page);
    const toggle = () => ui.getByRole("switch", { name: "Web App access" });
    await ui.findByText("On · bound to @rvale");
    expect(toggle().hasAttribute("disabled")).toBe(false);

    ui.rerender(
      <Devices
        hosts={[host("studio", "Vega Studio", "connected", ENROLS)]}
        onOpenHosts={() => undefined}
      />
    );
    await ui.findByText("· Web App · signed in as @rvale");
    const reply = Promise.withResolvers<void>();
    fake.answer("webAppAccess.status", async () => {
      await reply.promise;

      return { ok: false, error: { code: "Failed", message: "away" } };
    });
    ui.rerender(page);
    expect(toggle().hasAttribute("disabled")).toBe(true);
    expect(ui.container.textContent).not.toContain("@rvale");
    await act(async () => reply.resolve());
    expect(ui.getByText("Couldn't check · away")).toBeTruthy();
    expect(toggle().hasAttribute("disabled")).toBe(true);
    fireEvent.click(toggle());
    expect(fake.sent("webAppAccess.disable")).toEqual([]);

    fake.answer("webAppAccess.status", () => status("ops"));
    fireEvent.click(ui.getByRole("button", { name: "Retry" }));
    await ui.findByText("On · bound to @ops");
    expect(toggle().hasAttribute("disabled")).toBe(false);
    expect(ui.getByRole("switch", { description: "On · bound to @ops" })).toBe(toggle());
    expect(fake.sent("webAppAccess.status")).toHaveLength(4);
    fake.answerOk("webAppAccess.disable", {
      state: "off",
      account: null,
      accountId: null,
      connected: false,
    });
    await act(async () => fireEvent.click(toggle()));
    expect(fake.sent("webAppAccess.disable")).toEqual([{ hostKey: "studio" }]);
  });

  const rowOf = (refresh: string, link = safariLink) => {
    const device = devicesOf([ready("studio", "Vega Studio", [link])])[0];

    if (device === undefined) throw new Error("no device");
    const reach = unlinkReachOf([], device);

    return (
      <DeviceRow
        device={device}
        hostLabels={["Vega Studio"]}
        now={Date.parse("2026-12-16T09:45:00Z")}
        busy={null}
        reach={reach}
        refresh={refresh}
        onUnlink={() => undefined}
        onRetry={() => undefined}
      />
    );
  };

  test("a pending Safari read never labels Firefox, even on the same Host connection", async () => {
    const safariReply = Promise.withResolvers<ReturnType<typeof status>>();
    fake.answer("webAppAccess.status", () => safariReply.promise);
    const ui = render(rowOf("same"));
    fake.answer("webAppAccess.status", () => status("ops"));
    const firefox = rowOf("same", await safari({ name: "Firefox", noiseKey: noiseKey() }));
    await act(async () => ui.rerender(firefox));
    await act(async () => safariReply.resolve(status("rvale")));
    expect(ui.container.textContent).not.toContain("@rvale");
    expect(ui.container.textContent).toContain("Firefox · Web App · signed in as @ops");
  });

  test("a refused browser read shows no login from an earlier link", async () => {
    fake.answer("webAppAccess.status", () => status("rvale"));
    const ui = render(rowOf("a"));
    await ui.findByText("· Web App · signed in as @rvale");
    fake.refuse("webAppAccess.status", { code: "Failed", message: "away" });
    const firefox = rowOf("b", await safari({ name: "Firefox", noiseKey: noiseKey() }));
    await act(async () => ui.rerender(firefox));
    expect(ui.container.textContent).toContain("Firefox · Web App");
    expect(ui.container.textContent).not.toContain("signed in as");
  });

  test("is read again on each visit, so a rebind shows", async () => {
    let login = "rvale";
    fake.answer("webAppAccess.status", () => status(login));

    const first = render(rowOf("a"));
    await first.findByText("· Web App · signed in as @rvale");
    first.unmount();

    login = "ops";
    const second = render(rowOf("a"));

    await second.findByText("· Web App · signed in as @ops");
  });

  test("is read again when its links or their connections change", async () => {
    let login = "rvale";
    fake.answer("webAppAccess.status", () => status(login));

    const ui = render(rowOf("studio:d1:1"));
    await ui.findByText("· Web App · signed in as @rvale");

    login = "ops";
    ui.rerender(rowOf("studio:d1:2"));

    await ui.findByText("· Web App · signed in as @ops");
  });
});
