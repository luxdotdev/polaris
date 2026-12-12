import "../../test/dom.testing.ts";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { installFakeBridge } from "../../test/bridge.testing.ts";
import { standInBridge } from "../bridge.ts";
import { useHarnessModels, resetLive } from "./live.ts";

afterEach(() => {
  cleanup();
  resetLive();
  standInBridge(null);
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
