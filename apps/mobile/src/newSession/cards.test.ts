import { describe, expect, test } from "bun:test";
import { Model, ModelId } from "@polaris/protocol";
import { cardCaption, cardColumns, cardOptions } from "./cards.ts";
import type { HarnessOption } from "./harness.ts";

const option = (kind: string, status: HarnessOption["status"] = "ready"): HarnessOption => ({
  kind,
  name: kind,
  status,
  startable: status === "ready" || status === "unknown",
  permissionModes: [],
});

const model = (id: string, name: string, isDefault = false) =>
  Model.make({
    id: ModelId.make(id),
    name,
    description: null,
    efforts: [],
    defaultEffort: null,
    isDefault,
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

describe("cardCaption", () => {
  const models = [model("opus", "Opus 5.5", true), model("sonnet", "Sonnet 5.5")];

  test("a startable Harness names the Model it would start on: the pick, else the default", () => {
    expect(cardCaption(option("claude"), models, null)).toBe("Opus 5.5");
    expect(cardCaption(option("claude"), models, models[1] ?? null)).toBe("Sonnet 5.5");
  });

  test("one that can't start says why, in the Desktop App's words", () => {
    expect(cardCaption(option("opencode", "needs-sign-in"), models, null)).toBe("Needs sign-in");
  });
});

test("cards side by side only once the column is wide (unfolded), compact rows before it's measured", () => {
  expect([cardColumns(null), cardColumns(360), cardColumns(640)]).toEqual([1, 1, 2]);
});
