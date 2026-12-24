import "../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Result } from "../../../shared/api.ts";
import type {
  LinkedDeviceView,
  LinkOfferView,
  LinkResultView,
} from "../../../shared/linkedDevicesContract.ts";
import { type FakeBridge, installFakeBridge } from "../../test/bridge.testing.ts";
import { standInBridge } from "../bridge.ts";
import { Devices } from "./DevicesPage.tsx";
import { host, noiseKey, phone, route } from "./fixture.testing.ts";

let fake: FakeBridge;

beforeEach(() => {
  fake = installFakeBridge();
});

afterEach(() => {
  cleanup();
  standInBridge(null);
});

const LINK = "polaris-link:v2:secret-part";

const hosts = [host("studio", "Vega Studio"), host("pi", "Raspberry Pi 4")];

/** Both Hosts on the relay; `devices.finishLink` waits for the returned `finish`. */
const relayOn = async () => {
  const on = await route("on");
  fake.answerOk("relayRoute.status", on);
  fake.answerOk("devices.list", []);
  fake.answerOk("devices.startLink", {
    hostKey: "studio",
    linkId: "link-1",
    linkString: LINK,
    expiresAt: new Date(Date.now() + 300_000).toISOString(),
    shareTo: ["pi"],
  });

  const finish = Promise.withResolvers<Result<LinkResultView>>();
  fake.answer("devices.finishLink", () => finish.promise);
  fake.answerOk("devices.cancelLink", undefined);

  return finish;
};

const page = (onOpenHosts: () => void = () => undefined) =>
  within(render(<Devices hosts={hosts} onOpenHosts={onOpenHosts} />).container);

const lists = () => fake.sent("devices.list").length;

test("linking shows the link as a QR code, copies it through the clearing clipboard, and reloads once linked", async () => {
  const finish = await relayOn();
  const view = page();

  fireEvent.click(await view.findByRole("button", { name: "Link a device" }));

  expect(await view.findByRole("img", { name: "Link QR code" })).toBeTruthy();
  expect(
    view.getByText(/reaches Vega Studio and Raspberry Pi 4 through the Polaris Relay/)
  ).toBeTruthy();
  expect(view.queryByText(LINK)).toBeNull();

  fireEvent.click(view.getByRole("button", { name: "Copy link" }));
  await view.findByRole("button", { name: "Copied" });
  expect(fake.sent("clipboard.writeSecret")).toEqual([{ text: LINK }]);
  expect(fake.sent("devices.finishLink")).toEqual([
    { hostKey: "studio", linkId: "link-1", shareTo: ["pi"] },
  ]);

  const before = lists();
  finish.resolve({
    ok: true,
    value: { device: await phone({ noiseKey: noiseKey() }), shares: [{ hostKey: "pi", ok: true }] },
  });

  await waitFor(() => expect(lists()).toBeGreaterThan(before));
  expect(view.queryByRole("img", { name: "Link QR code" })).toBeNull();
});

test("after Cancel, the link's late end neither reopens the panel nor reloads the devices", async () => {
  const finish = await relayOn();
  const view = page();

  fireEvent.click(await view.findByRole("button", { name: "Link a device" }));
  await view.findByRole("img", { name: "Link QR code" });
  fireEvent.click(view.getByRole("button", { name: "Cancel" }));

  // RX1-2: Cancel ends the link on its Host, not just the panel.
  expect(fake.sent("devices.cancelLink")).toEqual([{ hostKey: "studio", linkId: "link-1" }]);

  await view.findByRole("button", { name: "Link a device" });

  const before = lists();
  await act(async () =>
    finish.resolve({ ok: false, error: { code: "Expired", message: "The link expired." } })
  );

  expect(view.getByRole("button", { name: "Link a device" })).toBeTruthy();
  expect(view.queryByText(/The link ended/)).toBeNull();
  expect(lists()).toBe(before);
});

test("a phone that used the link just before a confirmed Cancel is said and listed, never closed unseen (V-350)", async () => {
  const finish = await relayOn();
  const view = page();

  fireEvent.click(await view.findByRole("button", { name: "Link a device" }));
  await view.findByRole("img", { name: "Link QR code" });
  fireEvent.click(view.getByRole("button", { name: "Cancel" }));
  await view.findByRole("button", { name: "Link a device" });

  const before = lists();
  finish.resolve({
    ok: true,
    value: { device: await phone({ noiseKey: noiseKey() }), shares: [] },
  });

  expect(await view.findByText(/Your phone linked before the link was cancelled/)).toBeTruthy();
  await waitFor(() => expect(lists()).toBeGreaterThan(before));
});

test("leaving the page while a link waits ends the link on its Host (RX1-2)", async () => {
  await relayOn();
  const rendered = render(<Devices hosts={hosts} onOpenHosts={() => undefined} />);

  fireEvent.click(await within(rendered.container).findByRole("button", { name: "Link a device" }));
  await within(rendered.container).findByRole("img", { name: "Link QR code" });
  rendered.unmount();

  expect(fake.sent("devices.cancelLink")).toEqual([{ hostKey: "studio", linkId: "link-1" }]);
});

test("unlinking a device unlinks it on every host it's on", async () => {
  const iphone = noiseKey();
  const onStudio = await phone({ noiseKey: iphone });
  const onPi = await phone({ noiseKey: iphone });
  fake.answerOk("relayRoute.status", await route("on"));
  fake.answer("devices.list", ({ hostKey }) => ({
    ok: true,
    value: [hostKey === "studio" ? onStudio : onPi],
  }));
  const view = page();

  const row = within(await view.findByTestId("device-row"));
  expect(row.getByText("Linked Oct 20 · not seen yet")).toBeTruthy();
  expect(row.getByRole("button", { name: "Unlink" }).dataset.variant).toBe("secondary");
  fireEvent.click(row.getByRole("button", { name: "Unlink" }));
  fireEvent.click(row.getByRole("button", { name: "Unlink Lucas's iPhone" }));

  await waitFor(() =>
    expect(fake.sent("devices.unlink")).toEqual([
      { hostKey: "studio", id: onStudio.id },
      { hostKey: "pi", id: onPi.id },
    ])
  );
});

test("Retry says which host listed the device and where it would be let in, and shares it only once confirmed (V-342)", async () => {
  const device = await phone({ noiseKey: noiseKey() });
  fake.answerOk("relayRoute.status", await route("on"));
  fake.answer("devices.list", ({ hostKey }) => ({
    ok: true,
    value: hostKey === "studio" ? [device] : [],
  }));
  const view = page();

  const row = within(await view.findByTestId("device-row"));
  expect(row.getByText(/not shared with Raspberry Pi 4/)).toBeTruthy();
  fireEvent.click(row.getByRole("button", { name: "Retry" }));

  expect(
    row.getByText(/^Vega Studio lists this device\. Sharing links it on Raspberry Pi 4 too/)
  ).toBeTruthy();
  expect(fake.sent("devices.share")).toEqual([]);
  fireEvent.click(row.getByRole("button", { name: `Share ${device.name}` }));

  await waitFor(() =>
    expect(fake.sent("devices.share")).toEqual([
      {
        hostKey: "pi",
        name: device.name,
        relayAddress: device.relayAddress,
        noiseKey: device.noiseKey,
      },
    ])
  );
});

test("a Retry's confirmation closes when the hosts it names change (V-342)", async () => {
  const device = await phone({ noiseKey: noiseKey() });
  fake.answerOk("relayRoute.status", await route("on"));
  fake.answer("devices.list", ({ hostKey }) => ({
    ok: true,
    value: hostKey === "studio" ? [device] : [],
  }));
  const rendered = render(<Devices hosts={hosts} onOpenHosts={() => undefined} />);
  const view = within(rendered.container);
  const share = `Share ${device.name}`;

  fireEvent.click(await view.findByRole("button", { name: "Retry" }));
  expect(view.getByRole("button", { name: share })).toBeTruthy();

  // A third host joins: a Share pressed now would let the device in there too.
  rendered.rerender(
    <Devices hosts={[...hosts, host("vm", "Linux VM")]} onOpenHosts={() => undefined} />
  );

  await view.findByText(/not shared with Raspberry Pi 4 and Linux VM/);
  expect(view.queryByRole("button", { name: share })).toBeNull();
  expect(fake.sent("devices.share")).toEqual([]);
});

test("Retry shows the key it shares, and marks a name another key has (V-534)", async () => {
  const real = await phone({ noiseKey: noiseKey() });
  // A right-to-left override, a zero-width space and a bell: it draws as the real one's name.
  const other = await phone({ noiseKey: noiseKey(), name: "\u202ELucas's\u200B iPhone\u0007" });
  const ipad = await phone({ noiseKey: noiseKey(), name: "Studio iPad" });
  fake.answerOk("relayRoute.status", await route("on"));
  fake.answer("devices.list", ({ hostKey }) => ({
    ok: true,
    value: hostKey === "studio" ? [real, other, ipad] : [real],
  }));
  const view = page();

  await waitFor(() => expect(view.getAllByTestId("device-row")).toHaveLength(3));
  const rows = view.getAllByTestId("device-row").map((row) => within(row));

  expect(rows.map((r) => r.queryByText(/same name as another device/) !== null)).toEqual([
    true,
    true,
    false,
  ]);

  const [, forged] = rows;

  if (forged === undefined) throw new Error("the second phone has a row");
  fireEvent.click(forged.getByRole("button", { name: "Retry" }));

  expect(
    forged.getByText(/Another linked device is also named Lucas's iPhone, with a different key\./)
  ).toBeTruthy();
  expect(forged.getByText(/^Key /).textContent?.replace("Key ", "").replaceAll(" ", "")).toBe(
    other.noiseKey
  );

  fireEvent.click(forged.getByRole("button", { name: "Share Lucas's iPhone" }));
  await waitFor(() =>
    expect(fake.sent("devices.share")).toMatchObject([
      { hostKey: "pi", name: "Lucas's iPhone", noiseKey: other.noiseKey },
    ])
  );
});

test("with the relay off everywhere, linking points to Hosts instead", async () => {
  fake.answerOk("relayRoute.status", await route("off"));
  fake.answerOk("devices.list", []);
  const opened: Array<true> = [];
  const view = page(() => opened.push(true));

  await view.findAllByRole("button", { name: "Turn on" });
  expect(view.queryByRole("button", { name: "Link a device" })).toBeNull();
  expect(view.getByText("Turn on the Polaris Relay for a host to link a device.")).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Open hosts" }));

  for (const turnOn of view.getAllByRole("button", { name: "Turn on" })) fireEvent.click(turnOn);

  expect(opened).toEqual([true, true, true]);
});

test("a host with presence keeps the map live while its device's session is open (ENG-629)", async () => {
  const withPresence = [
    host("studio", "Vega Studio", "connected", ["linked-devices", "linked-devices.presence"]),
  ];

  const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
  const iphone = await phone({ noiseKey: noiseKey(), lastUsedAt: hourAgo });

  fake.answerOk("relayRoute.status", await route("on"));
  fake.answerOk("devices.list", [iphone]);

  const view = within(
    render(<Devices hosts={withPresence} onOpenHosts={() => undefined} />).container
  );

  await view.findByText("No device live right now");
  const [feed] = fake.feeds("devices.watch");
  expect(feed?.input).toEqual({ hostKey: "studio" });

  act(() => feed?.listener.items([[{ ...iphone, connectedSince: hourAgo }]]));
  await view.findByText("1 device live, through 1 of 1 host");

  act(() => feed?.listener.items([[{ ...iphone, connectedSince: null }]]));
  await view.findByText("No device live right now");
});

describe("the reach map's packets", () => {
  afterEach(() => {
    delete document.documentElement.dataset.reduceMotion;
  });

  /** Vega Studio's relay connected with the iPhone fresh; the Pi's relay still connecting. */
  const oneLiveRoute = async () => {
    const iphone = noiseKey();
    const fresh = new Date(Date.now() - 60_000).toISOString();
    const connected = await route("on");
    const connecting = await route("on", false);
    fake.answer("relayRoute.status", ({ hostKey }) => ({
      ok: true,
      value: hostKey === "studio" ? connected : connecting,
    }));
    fake.answerOk("devices.list", [await phone({ noiseKey: iphone, lastUsedAt: fresh })]);
  };

  const packets = (view: ReturnType<typeof page>) => view.queryAllByTestId("packet").length;

  test("three cross each segment of the live route, and none the connecting one", async () => {
    await oneLiveRoute();
    const view = page();

    await view.findByText("1 device live, through 1 of 2 hosts");
    expect(packets(view)).toBe(2 * 3);
  });

  test("Reduce Motion keeps the map still, and turning it on mid-flow stops them", async () => {
    await oneLiveRoute();
    document.documentElement.dataset.reduceMotion = "true";
    const view = page();

    await view.findByText("1 device live, through 1 of 2 hosts");
    expect(packets(view)).toBe(0);

    document.documentElement.dataset.reduceMotion = "false";
    await waitFor(() => expect(packets(view)).toBe(6));
    document.documentElement.dataset.reduceMotion = "true";
    await waitFor(() => expect(packets(view)).toBe(0));
  });
});

describe("a link's cancel (V-339)", () => {
  test("a refused Cancel keeps the link with Retry and never reads as closed", async () => {
    await relayOn();
    fake.refuse("devices.cancelLink", { code: "Unavailable", message: "host not connected" });
    const view = page();

    fireEvent.click(await view.findByRole("button", { name: "Link a device" }));
    await view.findByRole("img", { name: "Link QR code" });
    fireEvent.click(view.getByRole("button", { name: "Cancel" }));

    expect(
      await view.findByText(/Couldn't cancel the link on Vega Studio: host not connected/)
    ).toBeTruthy();
    expect(view.queryByRole("img", { name: "Link QR code" })).toBeNull();
    expect(view.queryByRole("button", { name: "Link a device" })).toBeNull();

    fake.answerOk("devices.cancelLink", undefined);
    fireEvent.click(view.getByRole("button", { name: "Retry" }));

    await view.findByRole("button", { name: "Link a device" });
    expect(fake.sent("devices.cancelLink")).toEqual([
      { hostKey: "studio", linkId: "link-1" },
      { hostKey: "studio", linkId: "link-1" },
    ]);
    expect(view.queryByText(/Couldn't cancel/)).toBeNull();
  });

  test("leaving the page while the link is opening cancels it once its id arrives", async () => {
    await relayOn();
    const offered = Promise.withResolvers<Result<LinkOfferView>>();
    fake.answer("devices.startLink", () => offered.promise);
    const rendered = render(<Devices hosts={hosts} onOpenHosts={() => undefined} />);

    fireEvent.click(
      await within(rendered.container).findByRole("button", { name: "Link a device" })
    );
    await within(rendered.container).findByText("Opening a link…");
    rendered.unmount();

    offered.resolve({
      ok: true,
      value: {
        hostKey: "studio",
        linkId: "link-late",
        linkString: LINK,
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
        shareTo: [],
      },
    });

    await waitFor(() =>
      expect(fake.sent("devices.cancelLink")).toEqual([{ hostKey: "studio", linkId: "link-late" }])
    );
    expect(fake.sent("devices.finishLink")).toEqual([]);
  });
});

describe("Unlink's reach (V-340)", () => {
  test("Unlink waits while a connected host is still checking, and then reaches it too", async () => {
    const iphone = noiseKey();
    const onStudio = await phone({ noiseKey: iphone });
    const onPi = await phone({ noiseKey: iphone });
    const piList = Promise.withResolvers<Result<ReadonlyArray<LinkedDeviceView>>>();
    fake.answerOk("relayRoute.status", await route("on"));
    fake.answer("devices.list", ({ hostKey }) =>
      hostKey === "studio" ? { ok: true, value: [onStudio] } : piList.promise
    );
    const view = page();

    const row = within(await view.findByTestId("device-row"));
    expect(row.getByText("Checking Raspberry Pi 4…")).toBeTruthy();
    expect(row.getByRole("button", { name: "Unlink" }).hasAttribute("disabled")).toBe(true);

    piList.resolve({ ok: true, value: [onPi] });
    await waitFor(() =>
      expect(row.getByRole("button", { name: "Unlink" }).hasAttribute("disabled")).toBe(false)
    );
    fireEvent.click(row.getByRole("button", { name: "Unlink" }));
    fireEvent.click(row.getByRole("button", { name: "Unlink Lucas's iPhone" }));

    await waitFor(() =>
      expect(fake.sent("devices.unlink")).toEqual([
        { hostKey: "studio", id: onStudio.id },
        { hostKey: "pi", id: onPi.id },
      ])
    );
  });

  test("a host that reconnects while Unlink asks closes the ask, and nothing is sent until it answers", async () => {
    const iphone = noiseKey();
    const onStudio = await phone({ noiseKey: iphone });
    const onPi = await phone({ noiseKey: iphone });
    const piAgain = Promise.withResolvers<Result<ReadonlyArray<LinkedDeviceView>>>();
    let piAsks = 0;
    fake.answerOk("relayRoute.status", await route("on"));
    fake.answer("devices.list", ({ hostKey }) => {
      if (hostKey === "studio") return { ok: true, value: [onStudio] };
      piAsks += 1;

      return piAsks === 1 ? { ok: true, value: [onPi] } : piAgain.promise;
    });
    const reconnected = host("pi", "Raspberry Pi 4");
    const after = [hosts[0]!, { ...reconnected, status: { ...reconnected.status, epoch: 2 } }];
    const shown = render(<Devices hosts={hosts} onOpenHosts={() => undefined} />);
    const row = within(await within(shown.container).findByTestId("device-row"));
    await waitFor(() =>
      expect(row.getByRole("button", { name: "Unlink" }).hasAttribute("disabled")).toBe(false)
    );
    fireEvent.click(row.getByRole("button", { name: "Unlink" }));
    expect(row.getByText(/cuts it off from Vega Studio and Raspberry Pi 4 now/)).toBeTruthy();

    shown.rerender(<Devices hosts={after} onOpenHosts={() => undefined} />);

    await waitFor(() => expect(row.getByText("Checking Raspberry Pi 4…")).toBeTruthy());
    const confirm = row.queryByRole("button", { name: "Unlink Lucas's iPhone" });

    if (confirm !== null) fireEvent.click(confirm);
    expect(confirm).toBeNull();
    expect(fake.sent("devices.unlink")).toEqual([]);

    piAgain.resolve({ ok: true, value: [onPi] });
    await waitFor(() =>
      expect(row.getByRole("button", { name: "Unlink" }).hasAttribute("disabled")).toBe(false)
    );
    fireEvent.click(row.getByRole("button", { name: "Unlink" }));
    fireEvent.click(row.getByRole("button", { name: "Unlink Lucas's iPhone" }));
    await waitFor(() =>
      expect(fake.sent("devices.unlink")).toEqual([
        { hostKey: "studio", id: onStudio.id },
        { hostKey: "pi", id: onPi.id },
      ])
    );
  });

  test("a host this app isn't connected to is named in the confirmation, never claimed", async () => {
    const onStudio = await phone({ noiseKey: noiseKey() });
    fake.answerOk("relayRoute.status", await route("on"));
    fake.answerOk("devices.list", [onStudio]);

    const view = within(
      render(
        <Devices
          hosts={[host("studio", "Vega Studio"), host("pi", "Raspberry Pi 4", "offline")]}
          onOpenHosts={() => undefined}
        />
      ).container
    );

    const row = within(await view.findByTestId("device-row"));
    fireEvent.click(row.getByRole("button", { name: "Unlink" }));

    expect(
      row.getByText(
        "Unlinking cuts it off from Vega Studio now. Raspberry Pi 4 isn't connected to this app: if it's linked there, it stays linked until you unlink it again."
      )
    ).toBeTruthy();
    expect(row.queryByText(/every host/)).toBeNull();
  });
});
