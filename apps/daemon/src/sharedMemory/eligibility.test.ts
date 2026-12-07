import { expect, test } from "bun:test";
import { canUseSharedMemory } from "./eligibility.ts";

const eligible = {
  enabled: true,
  local: true,
  private: true,
  inspector: false,
  pairedSweep: false,
};

test("the opt-in applies to a private local Agent Session", () => {
  expect(canUseSharedMemory(eligible)).toBe(true);
});

test.each([
  ["off", { enabled: false }],
  ["Remote Agents", { local: false }],
  ["shared sessions", { private: false }],
  ["Inspectors", { inspector: true }],
  ["running paired Sweeps", { pairedSweep: true }],
] as const)("Shared Memory is unavailable to %s", (_restriction, overrides) => {
  expect(canUseSharedMemory({ ...eligible, ...overrides })).toBe(false);
});
