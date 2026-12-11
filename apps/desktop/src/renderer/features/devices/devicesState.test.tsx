import "../../test/dom.testing.ts";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { HostView } from "../../../shared/api.ts";
import { type FakeBridge, installFakeBridge } from "../../test/bridge.testing.ts";
import { Devices } from "./DevicesPage.tsx";
import { host, noiseKey, phone, route } from "./fixture.testing.ts";

let fake: FakeBridge;

beforeEach(() => {
  fake = installFakeBridge();
});

afterEach(cleanup);

const studio = host("studio", "Mac Studio");

const pi = host("pi", "Raspberry Pi 4");

const mount = (hosts: ReadonlyArray<HostView>) => {
  const rendered = render(<Devices hosts={hosts} onOpenHosts={() => undefined} />);

  return {
    view: within(rendered.container),
    set: (next: ReadonlyArray<HostView>) =>
      rendered.rerender(<Devices hosts={next} onOpenHosts={() => undefined} />),
  };
};

/** The word the reach map shows beside `label` ("offline", "checking", "on"…). */
const wordOf = (view: ReturnType<typeof mount>["view"], label: string) =>
  view
    .getAllByTestId("reach-host")
    .find((node) => node.textContent?.startsWith(label))
    ?.textContent?.slice(label.length);

/** A read that never answers. */
const hang = () => new Promise<never>(() => undefined);

test("a host that drops reads offline at once, even while another host's answer is slow", async () => {
  const on = await route("on");
  let piAnswers = true;
  fake.answer("relayRoute.status", ({ hostKey }) =>
    hostKey === "pi" && !piAnswers ? hang() : { ok: true, value: on }
  );
  fake.answerOk("devices.list", []);
  const page = mount([studio, pi]);
  await page.view.findByRole("button", { name: "Link a device" });

  piAnswers = false;
  page.set([{ ...studio, status: { ...studio.status, state: "offline" } }, pi]);

  await waitFor(() => expect(wordOf(page.view, "Mac Studio")).toBe("offline"));
});

test("a host added after the page opened shows Checking… at once", async () => {
  fake.answer("relayRoute.status", async ({ hostKey }) =>
    hostKey === "pi" ? hang() : { ok: true, value: await route("on") }
  );
  fake.answerOk("devices.list", []);
  const page = mount([studio]);
  await page.view.findByRole("button", { name: "Link a device" });

  page.set([studio, pi]);

  await waitFor(() => expect(wordOf(page.view, "Raspberry Pi 4")).toBe("checking"));
});

test("while a link waits, the empty list never says to turn the relay on", async () => {
  fake.answerOk("relayRoute.status", await route("on"));
  fake.answerOk("devices.list", []);
  fake.answerOk("devices.startLink", {
    hostKey: "studio",
    linkId: "link-1",
    linkString: "polaris-link:v2:secret-part",
    expiresAt: new Date(Date.now() + 300_000).toISOString(),
    shareTo: [],
  });
  fake.answer("devices.finishLink", () => hang());
  const page = mount([studio]);

  fireEvent.click(await page.view.findByRole("button", { name: "Link a device" }));
  await page.view.findByRole("img", { name: "Link QR code" });
  page.set([{ ...studio, status: { ...studio.status, state: "reconnecting" } }]);

  await waitFor(() => expect(wordOf(page.view, "Mac Studio")).toBe("reconnecting"));
  expect(
    page.view.queryByText("Turn on the Polaris Relay for a host to link a device.")
  ).toBeNull();
});

test("an unlinked device can't be unlinked again before the list comes back without it", async () => {
  const device = await phone({ noiseKey: noiseKey() });
  let lists = 0;
  fake.answerOk("relayRoute.status", await route("on"));
  fake.answer("devices.list", () => {
    lists += 1;

    return lists === 1 ? { ok: true, value: [device] } : hang();
  });
  fake.answerOk("devices.unlink", device);
  const page = mount([studio]);

  const row = within(await page.view.findByTestId("device-row"));
  fireEvent.click(row.getByRole("button", { name: "Unlink" }));
  fireEvent.click(row.getByRole("button", { name: `Unlink ${device.name}` }));
  await waitFor(() => expect(lists).toBe(2));
  await new Promise((settle) => setTimeout(settle, 20));

  expect(row.getByRole("button", { name: "Unlink" })).toHaveProperty("disabled", true);
});

test("a link that ended can be closed", async () => {
  fake.answerOk("relayRoute.status", await route("on"));
  fake.answerOk("devices.list", []);
  fake.refuse("devices.startLink", { code: "Unavailable", message: "relay down" });
  const page = mount([studio]);

  fireEvent.click(await page.view.findByRole("button", { name: "Link a device" }));
  await page.view.findByText("The link ended: relay down");
  fireEvent.click(page.view.getByRole("button", { name: "Close" }));

  expect(page.view.queryByText("The link ended: relay down")).toBeNull();
});
