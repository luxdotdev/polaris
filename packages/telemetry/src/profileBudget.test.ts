import { expect, test } from "bun:test";
import { DEFAULT_PROFILE_BUDGETS, isBudgetExceeded } from "./profileBudget.ts";

test("isBudgetExceeded checks each budget strictly above its threshold", () => {
  expect(
    isBudgetExceeded({ metric: "workspace-switch", observedMs: 100 }, DEFAULT_PROFILE_BUDGETS)
  ).toBe(false);
  expect(
    isBudgetExceeded({ metric: "workspace-switch", observedMs: 101 }, DEFAULT_PROFILE_BUDGETS)
  ).toBe(true);
  expect(
    isBudgetExceeded({ metric: "frame-budget", observedMs: 16.7 }, DEFAULT_PROFILE_BUDGETS)
  ).toBe(false);
  expect(
    isBudgetExceeded({ metric: "frame-budget", observedMs: 24 }, DEFAULT_PROFILE_BUDGETS)
  ).toBe(true);
  expect(
    isBudgetExceeded({ metric: "turn-latency", observedMs: 5_000 }, DEFAULT_PROFILE_BUDGETS)
  ).toBe(false);
  expect(
    isBudgetExceeded({ metric: "turn-latency", observedMs: 5_500 }, DEFAULT_PROFILE_BUDGETS)
  ).toBe(true);
  expect(isBudgetExceeded({ metric: "turn-latency", observedMs: Number.NaN })).toBe(false);
});
