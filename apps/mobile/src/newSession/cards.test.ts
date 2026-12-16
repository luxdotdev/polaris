import { describe, expect, test } from "bun:test";
import { cardCaption, cardColumns, cardOptions } from "./cards.ts";
import type { HarnessOption } from "./harness.ts";

const option = (kind: string, status: HarnessOption["status"] = "ready"): HarnessOption => ({
  kind,
  name: kind,
  status,
  startable: status === "ready" || status === "unknown",
  permissionModes: [],
});

const kinds = (options: ReadonlyArray<HarnessOption>) => options.map((o) => o.kind);

describe("cardOptions", () => {
  const options = [
    option("opencode", "needs-sign-in"),
    option("claude"),
    option("codex"),
    option("cursor"),
  ];

  const lastUsed = new Map([
    ["codex", "2026-12-14T09:00:00Z"],
    ["claude", "2026-12-15T09:00:00Z"],
  ]);

  test("ready ones first, the most recently used leading, at most three", () => {
    expect(kinds(cardOptions(options, lastUsed, "claude"))).toEqual(["claude", "codex", "cursor"]);
  });

  test("a chosen Harness past the first three takes the last card", () => {
    expect(kinds(cardOptions(options, lastUsed, "opencode"))).toEqual([
      "claude",
      "codex",
      "opencode",
    ]);
  });
});

test("a card that can't start says why, in the Desktop App's words, instead of its Model", () => {
  expect([
    cardCaption(option("claude"), "Opus 5.5"),
    cardCaption(option("gemini", "unknown"), "Default"),
    cardCaption(option("opencode", "needs-sign-in"), "Default"),
  ]).toEqual(["Opus 5.5", "Default", "Needs sign-in"]);
});

test("cards side by side only once the column is wide (unfolded), compact rows before it's measured", () => {
  expect([cardColumns(null), cardColumns(360), cardColumns(640)]).toEqual([1, 1, 2]);
});
