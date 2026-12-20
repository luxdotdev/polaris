import "../../test/dom.testing.ts";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, jest, test } from "bun:test";
import { installFakeBridge } from "../../test/bridge.testing.ts";
import { WEB_CLIENT_CAPABILITIES } from "../../../shared/api.ts";
import { rawBridge, standInBridge } from "../bridge.ts";
import { useAvailabilityReports, useHarnessModels, resetLive } from "./live.ts";

afterEach(() => {
  cleanup();
  resetLive();
  jest.useRealTimers();
  standInBridge(null);
});

test("a held feed reopens after a disconnect, but never retries a refusal", () => {
  jest.useFakeTimers();
  const bridge = installFakeBridge();
  bridge.refuse("harness.availability", { code: "NotConnected", message: "offline" });
  renderHook(() => useAvailabilityReports(["refused", "unsupported", "offline"]));

  const feeds = () => bridge.feeds("harness.availability");

  for (const [index, code] of ["NotGranted", "Unsupported", "NotConnected"].entries()) {
    feeds()[index]?.listener.end?.({ code, message: code });
  }

  jest.runOnlyPendingTimers();
  expect(feeds().map((feed) => feed.input.hostKey)).toEqual([
    "refused",
    "unsupported",
    "offline",
    "offline",
  ]);
});

test("the Web App reads Harness availability without opening the local-only watch", async () => {
  const fake = installFakeBridge();
  const api = rawBridge();

  if (api === null) throw new Error("missing fake bridge");
  standInBridge({ ...api, capabilities: WEB_CLIENT_CAPABILITIES });
  const report = { harnesses: [], checkedAt: "2026-09-30T00:00:00.000Z" };
  fake.answerOk("harness.availability", report);
  const hook = renderHook(() => useAvailabilityReports(["web"]));
  await act(async () => {});
  expect(hook.result.current.web).toEqual(report);
  expect(fake.feeds("harness.availability")).toHaveLength(0);
});

let hosts = 0;

test.each([
  ["not asked for", false, false],
  ["read from the cache, with nothing there", "cached", false],
  ["asked for, with no answer yet", true, true],
] as const)("a listing %s is loading only while it is asked for (06-11)", (_, enabled, loading) => {
  hosts += 1;
  const bridge = installFakeBridge();

  bridge.answer("harness.models", () => new Promise(() => undefined));
  const hook = renderHook(() => useHarnessModels(`live-models-${hosts}`, "codex", enabled));

  expect(hook.result.current.loading).toBe(loading);
});
