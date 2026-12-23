import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { installFakeBridge, type FakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { settingsStore } from "../store.ts";
import { DEFAULT_PRODUCT_TELEMETRY_SETTINGS } from "@polaris/protocol";
import {
  fakeDaemons,
  host,
  liveDaemons,
  mountWith,
  resetChoice,
  useChoice,
} from "./fixtures.testing.tsx";
import { TelemetryNotice } from "./TelemetryNotice.tsx";
import { resetTelemetry } from "./data.ts";

let fake: FakeBridge;

beforeEach(() => {
  fake = installFakeBridge();
  fakeDaemons(fake, {});
});

afterEach(() => {
  cleanup();
  standInBridge(null);
  resetTelemetry();
  resetChoice();
});

/** The notice beside a composer stand-in, as the session panel lays them out. */
const mount = (hosts = [host("studio", "Vega Studio")]) =>
  mountWith(
    hosts,
    <>
      <TelemetryNotice />
      <textarea aria-label="Composer" />
    </>
  );

const notice = () => screen.queryByRole("complementary", { name: "Product telemetry" });

const click = (name: string) =>
  act(async () => fireEvent.click(screen.getByRole("button", { name })));

const saved = () => fake.sent("settings.setProductTelemetry").map((input) => input.value);

test("the notice shows the agreed copy while reports are held", async () => {
  useChoice(fake);
  await mount();

  expect(notice()?.textContent).toContain("Help make Polaris better with anonymous usage metrics");
  expect(notice()?.textContent).toContain(
    "Counts and timings each hour, never your code or prompts. Nothing is sent until you dismiss this."
  );
});

test("Dismiss releases the hold, keeps the tiers, and the notice goes", async () => {
  useChoice(fake);
  await mount();

  await click("Dismiss");

  expect(saved()).toHaveLength(1);
  expect(saved()[0]).toMatchObject({ usageMetrics: true, crashReports: true, explicit: false });
  expect(saved()[0]?.noticeDismissedAt).not.toBeNull();
  expect(notice()).toBeNull();
});

test("Turn off sets every tier off as an explicit choice and the notice goes", async () => {
  useChoice(fake);
  await mount();

  await click("Turn off");

  expect(saved()[0]).toMatchObject({
    usageMetrics: false,
    crashReports: false,
    cpuProfiles: false,
    explicit: true,
  });
  expect(saved()[0]?.noticeDismissedAt).not.toBeNull();
  expect(notice()).toBeNull();
});

test("What's sent opens the Settings page without changing the choice itself", async () => {
  useChoice(fake);
  const { navigation } = await mount();

  await click("What's sent");

  expect(navigation.current().settings?.section).toBe("telemetry");
  expect(saved()).toEqual([]);
});

test("the notice's actions read exactly What's sent, Turn off and Dismiss (DESIGN.md)", async () => {
  useChoice(fake);
  await mount();

  expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual([
    "What's sent",
    "Turn off",
    "Dismiss",
  ]);
});

test("Turn off reaches every connected Host, including one that chose its own tiers", async () => {
  useChoice(fake);

  const hosts = liveDaemons(fake, {
    studio: DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
    vm: { ...DEFAULT_PRODUCT_TELEMETRY_SETTINGS, cpuProfiles: true, explicit: true },
  });

  await mount([host("studio", "Vega Studio"), host("vm", "Linux VM")]);

  await click("Turn off");

  for (const key of ["studio", "vm"])
    expect(hosts[key]).toMatchObject({
      usageMetrics: false,
      crashReports: false,
      cpuProfiles: false,
      explicit: true,
    });
});

test("a dismissed notice never comes back, and none shows before main has answered", async () => {
  useChoice(fake, { noticeDismissedAt: "2026-12-09T10:00:00.000Z" });
  await mount();
  expect(notice()).toBeNull();

  cleanup();
  useChoice(fake);
  settingsStore.setState({ version: "" });
  await mount();
  expect(notice()).toBeNull();
});

test("the notice never blocks the composer: no dialog, focus stays, typing works", async () => {
  useChoice(fake);
  await mount();
  const composer = screen.getByRole("textbox", { name: "Composer" });

  act(() => composer.focus());
  fireEvent.change(composer, { target: { value: "keep going" } });

  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(composer);
  expect(composer).toHaveProperty("value", "keep going");
  expect(notice()).not.toBeNull();
});
