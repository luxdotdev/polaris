import "../../../test/dom.testing.ts";
import {
  DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
  type ProductTelemetrySettings,
} from "@polaris/protocol";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { installFakeBridge, type FakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import {
  DEV_APP,
  fakeApp,
  host,
  liveDaemons,
  mountWith,
  resetChoice,
  useChoice,
} from "./fixtures.testing.tsx";
import { resetTelemetry } from "./data.ts";
import { ProductTelemetryPublisher, resetPushed } from "./hostSync.ts";
import { TelemetryPage } from "./TelemetryPage.tsx";
import { drained } from "../../session/drain.testing.ts";

let fake: FakeBridge;

beforeEach(() => {
  fake = installFakeBridge();
  resetPushed();
});

afterEach(() => {
  cleanup();
  standInBridge(null);
  resetTelemetry();
  resetChoice();
});

const DISMISSED = "2026-12-09T10:00:00.000Z";

const ALL_OFF: ProductTelemetrySettings = {
  usageMetrics: false,
  crashReports: false,
  cpuProfiles: false,
  explicit: true,
  noticeDismissedAt: DISMISSED,
};

const settle = () => act(drained);

test("a Host the phone turned off stays off when a stale Desktop App reconnects", async () => {
  useChoice(fake, { noticeDismissedAt: DISMISSED });
  const hosts = liveDaemons(fake, { studio: ALL_OFF });

  await mountWith([host("studio", "Vega Studio")], <ProductTelemetryPublisher />);
  await settle();

  expect(fake.sent("telemetry.hostSetting")).not.toEqual([]);
  expect(fake.sent("telemetry.setHostSetting")).toEqual([]);
  expect(hosts.studio).toEqual(ALL_OFF);
});

test("on connect a Host on defaults only loses tiers this app turned off, and its hold is released", async () => {
  useChoice(fake, { ...ALL_OFF, usageMetrics: true, cpuProfiles: true });

  const hosts = liveDaemons(fake, {
    studio: DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
    vm: { ...ALL_OFF, crashReports: true },
  });

  await mountWith(
    [host("studio", "Vega Studio"), host("vm", "Linux VM")],
    <ProductTelemetryPublisher />
  );
  await settle();

  // Stable leaves CPU profiles off there; this app's choice can't turn them on.
  expect(hosts.studio).toEqual({ ...ALL_OFF, usageMetrics: true });
  expect(hosts.vm).toEqual({ ...ALL_OFF, crashReports: true });
});

test("a switch applies just that tier to each Host's own latest value", async () => {
  useChoice(fake, { noticeDismissedAt: DISMISSED });
  const hosts = liveDaemons(fake, { studio: ALL_OFF, vm: DEFAULT_PRODUCT_TELEMETRY_SETTINGS });

  await mountWith([host("studio", "Vega Studio"), host("vm", "Linux VM")], <TelemetryPage />);
  await settle();
  const sent = within(screen.getByRole("heading", { name: "What's sent" }).closest("section")!);
  await act(async () => fireEvent.click(sent.getByRole("switch", { name: "CPU profiles" })));
  await settle();

  expect(hosts.studio).toEqual({ ...ALL_OFF, cpuProfiles: true });
  // Opening the page released the hold here; the other tiers stay as Stable had them.
  expect(hosts.vm).toMatchObject({
    usageMetrics: true,
    crashReports: true,
    cpuProfiles: true,
    explicit: true,
  });
  expect(hosts.vm?.noticeDismissedAt).not.toBeNull();
});

test("a Host whose write failed is reconciled again on the next change", async () => {
  useChoice(fake, ALL_OFF);
  liveDaemons(fake, {});
  fake.refuse("telemetry.setHostSetting", { code: "Busy", message: "try later" });
  const view = await mountWith([host("studio", "Vega Studio")], <ProductTelemetryPublisher />);
  await settle();
  expect(fake.sent("telemetry.setHostSetting")).toHaveLength(1);

  act(() => view.store.setState((s) => ({ hosts: [...s.hosts] })));
  await settle();

  expect(fake.sent("telemetry.setHostSetting")).toHaveLength(2);
});

test("with the page open, a release and a switch leave the switch, the status and the rail agreeing", async () => {
  useChoice(fake);
  const hosts = liveDaemons(fake, { studio: DEFAULT_PRODUCT_TELEMETRY_SETTINGS });
  fakeApp(fake, { status: DEV_APP, ids: [] });
  await mountWith([host("studio", "Vega Studio")], <TelemetryPage />);
  await settle();

  const fact = () => document.querySelector('[data-host="studio"]')?.textContent;

  const rail = (name: string) =>
    [...document.querySelectorAll('[data-testid="telemetry-output"]')]
      .find((el) => el.textContent?.startsWith(name))
      ?.getAttribute("data-on");

  // Opening the page released the hold there, and the map shows it sending.
  expect(hosts.studio?.noticeDismissedAt).not.toBeNull();
  expect(fact()).toBe("Vega Studio14:00");
  expect(rail("Reports")).toBe("true");

  const sent = within(screen.getByRole("heading", { name: "What's sent" }).closest("section")!);

  for (const name of ["Usage metrics", "Crash reports"])
    await act(async () => fireEvent.click(sent.getByRole("switch", { name })));
  await settle();

  expect(sent.getByRole("switch", { name: "Usage metrics" }).getAttribute("aria-checked")).toBe(
    "false"
  );
  expect(fact()).toBe("Vega StudioOFF");
  expect(rail("Reports")).toBe("false");
});

test("a Host whose setting can't be read is never written, not even with a user action", async () => {
  useChoice(fake, ALL_OFF);
  liveDaemons(fake, {});
  fake.refuse("telemetry.hostSetting", { code: "Timeout", message: "no answer" });
  await mountWith([host("studio", "Vega Studio")], <TelemetryPage />);
  await settle();

  const sent = within(screen.getByRole("heading", { name: "What's sent" }).closest("section")!);
  await act(async () => fireEvent.click(sent.getByRole("switch", { name: "CPU profiles" })));
  await settle();

  expect(fake.sent("telemetry.hostSetting")).not.toEqual([]);
  expect(fake.sent("telemetry.setHostSetting")).toEqual([]);
});

test("when a Host's status can't be read its hold isn't released past tiers this app turned off", async () => {
  useChoice(fake, ALL_OFF);
  const hosts = liveDaemons(fake, { studio: DEFAULT_PRODUCT_TELEMETRY_SETTINGS });
  fake.refuse("telemetry.status", { code: "Timeout", message: "no answer" });

  await mountWith([host("studio", "Vega Studio")], <ProductTelemetryPublisher />);
  await settle();

  expect(hosts.studio).toEqual(DEFAULT_PRODUCT_TELEMETRY_SETTINGS);
});

test("a Host whose setting couldn't be read on connect is read again on the next change", async () => {
  useChoice(fake, ALL_OFF);
  const hosts = liveDaemons(fake, { studio: DEFAULT_PRODUCT_TELEMETRY_SETTINGS });
  fake.refuse("telemetry.hostSetting", { code: "Timeout", message: "no answer" });
  const view = await mountWith([host("studio", "Vega Studio")], <ProductTelemetryPublisher />);
  await settle();
  expect(fake.sent("telemetry.setHostSetting")).toEqual([]);

  fake.answerOk("telemetry.hostSetting", DEFAULT_PRODUCT_TELEMETRY_SETTINGS);
  act(() => view.store.setState((s) => ({ hosts: [...s.hosts] })));
  await settle();

  expect(hosts.studio).toEqual(ALL_OFF);
});
