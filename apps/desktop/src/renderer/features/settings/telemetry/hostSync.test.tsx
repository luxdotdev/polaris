import "../../../test/dom.testing.ts";
import { DEFAULT_PRODUCT_TELEMETRY_SETTINGS } from "@polaris/protocol";
import { act, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { installFakeBridge, type FakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { saveProductTelemetry } from "../store.ts";
import { host, mountWith, useChoice } from "./fixtures.testing.tsx";
import { ProductTelemetryPublisher, resetPushed } from "./hostSync.ts";

let fake: FakeBridge;

beforeEach(() => {
  fake = installFakeBridge();
  resetPushed();
});

afterEach(() => {
  cleanup();
  standInBridge(null);
});

const DISMISSED = "2026-12-09T10:00:00.000Z";

test("the choice is written to each connected Host that differs, never to offline or older ones", async () => {
  useChoice(fake, { noticeDismissedAt: DISMISSED });
  fake.answer("telemetry.hostSetting", ({ hostKey }) => ({
    ok: true,
    value:
      hostKey === "vm"
        ? { ...DEFAULT_PRODUCT_TELEMETRY_SETTINGS, noticeDismissedAt: DISMISSED }
        : DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
  }));

  await mountWith(
    [
      host("studio", "Mac Studio"),
      host("vm", "Linux VM"),
      host("pi", "Raspberry Pi 4", "reconnecting"),
      host("old", "Old Mac", "connected", []),
    ],
    <ProductTelemetryPublisher />
  );
  await act(async () => undefined);

  expect(fake.sent("telemetry.setHostSetting")).toEqual([
    {
      hostKey: "studio",
      value: { ...DEFAULT_PRODUCT_TELEMETRY_SETTINGS, noticeDismissedAt: DISMISSED },
    },
  ]);
});

test("a change is pushed again, and a Host that refused is retried on the next change", async () => {
  useChoice(fake, { noticeDismissedAt: DISMISSED });
  fake.refuse("telemetry.hostSetting", {
    code: "NotFound",
    message: "no setting productTelemetry",
  });
  fake.refuse("telemetry.setHostSetting", {
    code: "NotFound",
    message: "no setting productTelemetry",
  });
  await mountWith([host("studio", "Mac Studio")], <ProductTelemetryPublisher />);
  await act(async () => undefined);
  expect(fake.sent("telemetry.setHostSetting")).toHaveLength(1);

  fake.answerOk("telemetry.setHostSetting", null);
  await act(async () => {
    await saveProductTelemetry((s) => ({ ...s, cpuProfiles: true, explicit: true }));
  });

  expect(fake.sent("telemetry.setHostSetting").at(-1)?.value).toMatchObject({
    cpuProfiles: true,
    explicit: true,
  });
});
