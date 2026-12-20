import "../../test/dom.testing.ts";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { type FakeBridge, installFakeBridge } from "../../test/bridge.testing.ts";
import { standInBridge } from "../bridge.ts";
import { useHarnessCommands } from "./live.ts";

let fake: FakeBridge;

beforeEach(() => {
  fake = installFakeBridge();
  // The Host is slow to list: the answer never comes in these tests.
  fake.answer("harness.commands", () => new Promise<never>(() => undefined));
});

afterEach(() => {
  cleanup();
  standInBridge(null);
});

test("a composer with no Harness or directory yet isn't reading commands it will never ask for", async () => {
  const { result } = renderHook(() => useHarnessCommands("mac", null, null, true));

  await act(async () => result.current.want());

  expect(result.current.loading).toBe(false);
  expect(fake.sent("harness.commands")).toEqual([]);
});

test("once focused with a Harness and a directory, it reads until the Host answers", async () => {
  const { result } = renderHook(() => useHarnessCommands("mac", "claude-code", "/repo/one", true));

  await act(async () => result.current.want());

  expect(result.current.loading).toBe(true);
  expect(fake.sent("harness.commands").length).toBe(1);
});
