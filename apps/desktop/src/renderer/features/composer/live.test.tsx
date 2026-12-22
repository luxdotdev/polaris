import "../../test/dom.testing.ts";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { RequestOutput } from "../../../shared/api.ts";
import { type FakeBridge, installFakeBridge } from "../../test/bridge.testing.ts";
import { standInBridge } from "../bridge.ts";
import { useHarnessCommands } from "./live.ts";

type Listing = RequestOutput<"harness.commands">;

const LISTING: Listing = {
  harness: "claude-code",
  cwd: "/repo/one",
  fetchedAt: "2026-11-10T00:00:00.000Z",
  commands: [
    {
      name: "simplify",
      sigil: "/",
      description: "Simplify it",
      argumentHint: null,
      kind: "skill",
      source: "user",
      plugin: null,
      run: "text",
      action: null,
      template: null,
    },
  ],
};

let fake: FakeBridge;

beforeEach(() => {
  fake = installFakeBridge();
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
  const answer = Promise.withResolvers<{ ok: true; value: Listing }>();

  fake.answer("harness.commands", () => answer.promise);
  const { result } = renderHook(() => useHarnessCommands("mac", "claude-code", "/repo/one", true));

  await act(async () => result.current.want());

  expect(result.current.loading).toBe(true);
  expect(fake.sent("harness.commands").length).toBe(1);

  await act(async () => answer.resolve({ ok: true, value: LISTING }));

  expect(result.current.loading).toBe(false);
  expect(result.current.options.map((o) => o.name)).toEqual(["simplify"]);
});
