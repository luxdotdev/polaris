import { afterEach, describe, expect, test } from "bun:test";
import {
  chooseCollapse,
  clearCollapseChoices,
  collapseChoice,
  initialOpen,
  outputOpen,
} from "./collapse.ts";

afterEach(clearCollapseChoices);

const base = { running: false, failed: false, settled: true, choice: null };

describe("command output folding", () => {
  test("a settled success folds", () => {
    expect(outputOpen(base)).toBe(false);
    expect(outputOpen({ ...base, settled: false })).toBe(true);
  });

  test("never while running or failed", () => {
    expect(outputOpen({ ...base, running: true })).toBe(true);
    expect(outputOpen({ ...base, failed: true })).toBe(true);
  });

  test("the user's choice wins and is remembered per item", () => {
    expect(outputOpen({ ...base, choice: true })).toBe(true);
    expect(outputOpen({ ...base, failed: true, choice: false })).toBe(false);
    expect(collapseChoice("c-remembered")).toBeNull();
    chooseCollapse("c-remembered", true);
    expect(collapseChoice("c-remembered")).toBe(true);
  });
});

describe("tool runs and Subagents", () => {
  test("start folded, and the user's choice wins", () => {
    expect(initialOpen("run:a")).toBe(false);
    chooseCollapse("run:c", true);
    expect(initialOpen("run:c")).toBe(true);
  });
});
