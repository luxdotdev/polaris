import { expect, test } from "bun:test";
import { statSync } from "node:fs";
import { join } from "node:path";
import { TELEMETRY_MAX_USAGE_ENTRIES } from "../constants.ts";
import { tempDir } from "./tempDir.testing.ts";
import { reportQueue } from "./queue.ts";
import { base, entry, hourMs, report } from "./queue.testing.ts";

test("at 1 MiB the persisted queue drops the oldest Reports first even if enqueued late", () => {
  const path = join(tempDir(), "reports.json");
  const queue = reportQueue(path);
  const usage = Array.from({ length: TELEMETRY_MAX_USAGE_ENTRIES }, () => entry);
  const reports = Array.from({ length: 130 }, (_, i) => report(base + i * hourMs, usage));
  const now = base + reports.length * hourMs;

  for (const item of [...reports].reverse()) queue.enqueue(item, now);

  const saved = reportQueue(path).read(now).reports;
  expect(statSync(path).size).toBeLessThanOrEqual(1_048_576);
  expect(statSync(path).size).toBeGreaterThan(1_000_000);
  expect(saved.length).toBeLessThan(reports.length);
  expect(saved).toEqual(reports.slice(-saved.length));
}, 30_000);
