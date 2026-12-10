import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onboardingLog } from "./onboarding.ts";

const dirs: Array<string> = [];

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const path = () => {
  const dir = mkdtempSync(join(tmpdir(), "polaris-onboarding-"));
  dirs.push(dir);

  return join(dir, "onboarding.json");
};

const day1 = Date.parse("2026-12-01T10:20:00Z");

const day2 = Date.parse("2026-12-02T08:05:00Z");

test("each milestone fires once, across a restart, and stays pending until reported", () => {
  const file = path();
  let now = day1;
  const log = onboardingLog({ path: file, now: () => now, preexisting: false });

  expect(log.reach("first-host")).toBe(true);
  expect(log.reach("first-host")).toBe(false);
  expect(log.active()).toBe(false);

  const reopened = onboardingLog({ path: file, now: () => now, preexisting: false });
  expect(reopened.reach("first-host")).toBe(false);
  expect(reopened.unreported()).toEqual([
    ["installed", "2026-12-01T10:00:00Z"],
    ["first-host", "2026-12-01T10:00:00Z"],
  ]);

  reopened.markReported(["installed", "first-host"]);
  now = day2;
  expect(reopened.active()).toBe(true);
  expect(reopened.active()).toBe(false);
  expect(onboardingLog({ path: file, now: () => now, preexisting: false }).unreported()).toEqual([
    ["returned-second-day", "2026-12-02T08:00:00Z"],
  ]);
});

test("an install from before the log reports no funnel at all", () => {
  const log = onboardingLog({ path: path(), now: () => day2, preexisting: true });

  expect(log.reach("first-session")).toBe(false);
  expect(log.active()).toBe(false);
  expect(log.unreported()).toEqual([]);
});
