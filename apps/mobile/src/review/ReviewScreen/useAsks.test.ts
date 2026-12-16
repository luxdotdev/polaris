import { describe, expect, test } from "bun:test";
import { askBlocked } from "./useAsks.ts";

describe("why the ask sheet can't send while the Host is away", () => {
  test.each([
    ["reconnecting", "mac-studio reconnecting"],
    ["needs-attention", "mac-studio needs attention"],
    ["offline", "mac-studio offline"],
  ] as const)("%s names that state, never another", (state, words) => {
    expect(askBlocked(null, null, { name: "mac-studio.local", state })).toBe(words);
  });

  test("an unlinked Host, or one between connecting and live, is not called offline", () => {
    expect([
      askBlocked(null, null, null),
      askBlocked(null, null, { name: "mac-studio", state: "connected" }),
    ]).toEqual(["The host isn't connected", "The host isn't connected"]);
  });
});
