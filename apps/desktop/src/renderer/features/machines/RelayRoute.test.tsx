import "../../test/dom.testing.ts";
import { dismissToast } from "@polaris/ui";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { standInBridge } from "../bridge.ts";
import { type FakeBridge, installFakeBridge } from "../../test/bridge.testing.ts";
import { noiseKey, phone, route } from "../devices/fixture.testing.ts";
import { RelayRoute, relayAddress } from "./RelayRoute.tsx";
import { CONNECTING_POLLS, resetRelayRoutes } from "./relayMachine.ts";

let fake: FakeBridge;

beforeEach(() => {
  resetRelayRoutes();
  fake = installFakeBridge();
});

afterEach(() => {
  cleanup();
  // Sonner replays toasts still active to the next file's Toaster.
  dismissToast();
  resetRelayRoutes();
  standInBridge(null);
});

/** happy-dom lacks `oninput`, so React watches the focused field's value on key events. */
const type = (field: HTMLElement, value: string) => {
  act(() => field.focus());
  fireEvent.change(field, { target: { value } });
  fireEvent.keyUp(field, { key: "a" });
};

const row = () => within(render(<RelayRoute hostKey="studio" hostLabel="Vega Studio" />).container);

const answerEnable = (off: Awaited<ReturnType<typeof route>>) =>
  fake.answer("relayRoute.enable", ({ url }) => ({
    ok: true,
    value: { ...off, state: "on", url, connected: true },
  }));

test("off with no relay, the switch turns the route on with Polaris Cloud's relay", async () => {
  const off = await route("off");
  fake.answerOk("relayRoute.status", off);
  fake.answerOk("devices.list", []);
  answerEnable(off);
  const view = row();

  await view.findByText("Off · Polaris Cloud");
  expect(view.queryByLabelText("Relay URL")).toBeNull();
  fireEvent.click(view.getByRole("switch", { name: "Polaris Relay" }));

  await view.findByText("Connected · 0 devices · Polaris Cloud");
  expect(fake.sent("relayRoute.enable")).toEqual([
    { hostKey: "studio", url: "wss://relay.polaris.lux.dev/v1" },
  ]);
});

test("your own relay: the switch waits for its URL, turns on with it, and Polaris Cloud goes back", async () => {
  const off = await route("off");
  fake.answerOk("relayRoute.status", off);
  fake.answerOk("devices.list", []);
  answerEnable(off);
  const view = row();

  fireEvent.click(await view.findByRole("button", { name: "Use your own relay" }));
  await view.findByText("Add a relay to turn it on");
  const toggle = view.getByRole("switch", { name: "Polaris Relay" });
  expect(toggle).toHaveProperty("disabled", true);

  fireEvent.click(view.getByRole("button", { name: "Use Polaris Cloud" }));
  await view.findByText("Off · Polaris Cloud");
  expect(toggle).toHaveProperty("disabled", false);

  fireEvent.click(view.getByRole("button", { name: "Use your own relay" }));
  type(view.getByLabelText("Relay URL"), " wss://relay.lucas.dev/v1 ");
  fireEvent.click(toggle);

  await view.findByText("Connected · 0 devices");
  expect(fake.sent("relayRoute.enable")).toEqual([
    { hostKey: "studio", url: "wss://relay.lucas.dev/v1" },
  ]);
});

test("a host that stored its own relay keeps it: the field shows it and on sends it", async () => {
  const off = { ...(await route("off")), url: "wss://relay.lucas.dev/v1" };
  fake.answerOk("relayRoute.status", off);
  fake.answerOk("devices.list", []);
  answerEnable(off);
  const view = row();

  await view.findByText("Off");
  expect(view.getByLabelText("Relay URL")).toHaveProperty("value", "wss://relay.lucas.dev/v1");
  fireEvent.click(view.getByRole("switch", { name: "Polaris Relay" }));

  await view.findByText("Connected · 0 devices");
  expect(fake.sent("relayRoute.enable")).toEqual([
    { hostKey: "studio", url: "wss://relay.lucas.dev/v1" },
  ]);
});

test("on, it counts the devices still linked and turns off at once", async () => {
  fake.answerOk("relayRoute.status", await route("on"));
  fake.answerOk("devices.list", [
    await phone({ noiseKey: noiseKey() }),
    await phone({ noiseKey: noiseKey(), unlinkedAt: "2026-10-22T00:00:00.000Z" }),
  ]);
  fake.answerOk("relayRoute.disable", await route("off"));
  const view = row();

  await view.findByText("Connected · 1 device");
  fireEvent.click(view.getByRole("switch", { name: "Polaris Relay" }));

  await waitFor(() =>
    expect(view.getByRole("switch", { name: "Polaris Relay" }).getAttribute("aria-checked")).toBe(
      "false"
    )
  );
  expect(fake.sent("relayRoute.disable")).toEqual([{ hostKey: "studio" }]);
});

test("turned on before the host reaches the relay, it shows Connected once the host does", async () => {
  const off = await route("off");
  let reached = false;
  fake.answer("relayRoute.status", () => ({
    ok: true,
    value: { ...off, state: "on", url: "wss://relay.lucas.dev/v1", connected: reached },
  }));
  fake.answerOk("devices.list", []);
  const { container } = render(<RelayRoute hostKey="studio" hostLabel="Vega Studio" pollMs={10} />);
  const view = within(document.body);

  await view.findByText("Connecting…");
  expect(container.querySelector("[data-flow]")?.getAttribute("data-flow")).toBe("connecting");
  reached = true;

  await view.findByText("Connected · 0 devices");
});

test("going back to Polaris Cloud over a stored relay is stored, so a reload opens on Cloud", async () => {
  const off = { ...(await route("off")), url: "wss://relay.lucas.dev/v1" };
  let stored: string | null = off.url;
  fake.answer("relayRoute.status", () => ({ ok: true, value: { ...off, url: stored } }));
  fake.answer("relayRoute.setUrl", ({ url }) => {
    stored = url ?? "wss://relay.polaris.lux.dev/v1";

    return { ok: true, value: { ...off, url: stored } };
  });
  fake.answerOk("devices.list", []);
  const first = render(<RelayRoute hostKey="studio" hostLabel="Vega Studio" canSetUrl />);

  fireEvent.click(
    await within(first.container).findByRole("button", { name: "Use Polaris Cloud" })
  );
  await within(first.container).findByText("Off · Polaris Cloud");
  expect(fake.sent("relayRoute.setUrl")).toEqual([{ hostKey: "studio", url: null }]);
  first.unmount();

  const again = within(render(<RelayRoute hostKey="studio" hostLabel="Vega Studio" />).container);
  await again.findByText("Off · Polaris Cloud");
  expect(again.queryByLabelText("Relay URL")).toBeNull();
});

test("the footer's address is the relay the switch would use, or uses once on", async () => {
  const off = await route("off");
  const on = { ...off, state: "on" as const, url: "wss://relay.lucas.dev/v1" };

  expect(relayAddress(off, false, "")).toBe("wss://relay.polaris.lux.dev/v1");
  expect(relayAddress(off, true, " wss://mine.dev/v1 ")).toBe("wss://mine.dev/v1");
  expect(relayAddress(on, false, "")).toBe("wss://relay.lucas.dev/v1");
});

test("a status the host refuses says so with Retry, never Checking… for good", async () => {
  fake.refuse("relayRoute.status", { code: "Unavailable", message: "host not connected" });
  fake.answerOk("devices.list", []);
  const view = row();

  await view.findByText("Couldn't check · host not connected");
  expect(view.getByRole("switch", { name: "Polaris Relay" })).toHaveProperty("disabled", true);

  fake.answerOk("relayRoute.status", await route("off"));
  fireEvent.click(view.getByRole("button", { name: "Retry" }));
  await view.findByText("Off · Polaris Cloud");
});

test("connecting stops asking after a while and says it isn't connected, with Check again", async () => {
  const on = await route("on", false);
  fake.answerOk("relayRoute.status", on);
  fake.answerOk("devices.list", []);
  const { container } = render(<RelayRoute hostKey="studio" hostLabel="Vega Studio" pollMs={1} />);
  const view = within(document.body);
  const flow = () => container.querySelector("[data-flow]")?.getAttribute("data-flow");

  await view.findByText("Not connected");
  // A route that stopped asking no longer animates as if it were connecting.
  expect(flow()).toBe("off");
  const asked = fake.sent("relayRoute.status").length;
  expect(asked).toBe(CONNECTING_POLLS + 1);

  fake.answerOk("relayRoute.status", { ...on, connected: true });
  fireEvent.click(view.getByRole("button", { name: "Check again" }));
  await view.findByText("Connected · 0 devices");
});

test("the field follows what the host stored, not what was typed", async () => {
  const off = await route("off");
  fake.answerOk("relayRoute.status", off);
  fake.answerOk("devices.list", []);
  fake.answerOk("relayRoute.enable", {
    ...off,
    state: "on",
    url: "wss://mine.dev/v1",
    connected: true,
  });
  fake.answerOk("relayRoute.disable", { ...off, url: "wss://mine.dev/v1" });
  const view = row();

  fireEvent.click(await view.findByRole("button", { name: "Use your own relay" }));
  type(view.getByLabelText("Relay URL"), " wss://Mine.dev/v1/ ");
  fireEvent.click(view.getByRole("switch", { name: "Polaris Relay" }));
  await view.findByText("Connected · 0 devices");
  fireEvent.click(view.getByRole("switch", { name: "Polaris Relay" }));

  await view.findByText("Off");
  expect(view.getByLabelText("Relay URL")).toHaveProperty("value", "wss://mine.dev/v1");
});

test("a read sent before turning off that answers after it never turns the switch back on", async () => {
  const on = await route("on", false);
  let release: (() => void) | null = null;
  let reads = 0;
  fake.answer("relayRoute.status", () => {
    reads += 1;

    if (reads === 1) return { ok: true, value: on };

    return new Promise((resolve) => {
      release = () => resolve({ ok: true, value: on });
    });
  });
  fake.answerOk("devices.list", []);
  fake.answerOk("relayRoute.disable", await route("off"));
  render(<RelayRoute hostKey="studio" hostLabel="Vega Studio" pollMs={5} />);
  const view = within(document.body);

  await view.findByText("Connecting…");
  await waitFor(() => expect(release).not.toBeNull());
  fireEvent.click(view.getByRole("switch", { name: "Polaris Relay" }));
  await view.findByText(/^Off/);

  await act(async () => {
    release?.();
    await Promise.resolve();
  });
  expect(view.queryByText("Connecting…")).toBeNull();
  expect(view.getByRole("switch", { name: "Polaris Relay" }).getAttribute("aria-checked")).toBe(
    "false"
  );
});

test("going back to Polaris Cloud keeps the switch still until the host answers, and a refusal restores the field", async () => {
  const off = { ...(await route("off")), url: "wss://relay.lucas.dev/v1" };
  let refuse: (() => void) | null = null;
  fake.answerOk("relayRoute.status", off);
  fake.answerOk("devices.list", []);
  fake.answer(
    "relayRoute.setUrl",
    () =>
      new Promise((resolve) => {
        refuse = () => resolve({ ok: false, error: { code: "Unavailable", message: "no" } });
      })
  );
  render(<RelayRoute hostKey="studio" hostLabel="Vega Studio" canSetUrl />);
  const view = within(document.body);

  fireEvent.click(await view.findByRole("button", { name: "Use Polaris Cloud" }));
  expect(view.getByRole("switch", { name: "Polaris Relay" })).toHaveProperty("disabled", true);

  await act(async () => {
    refuse?.();
    await Promise.resolve();
  });
  await waitFor(() =>
    expect(view.getByLabelText("Relay URL")).toHaveProperty("value", "wss://relay.lucas.dev/v1")
  );
  expect(view.getByRole("switch", { name: "Polaris Relay" })).toHaveProperty("disabled", false);
});
