import { expect, test } from "bun:test";
import { join } from "node:path";
import { tempDir } from "./tempDir.testing.ts";
import { nextReports } from "./delivery.ts";
import { queuedReportKey, reportQueue } from "./queue.ts";
import { base, hourMs, report } from "./queue.testing.ts";

test("a deferred Report does not use a send slot and is preferred again when due", () => {
  const first = report(base);
  const later = Array.from({ length: 12 }, (_, i) => report(base + (i + 1) * hourMs));
  const queued = [first, ...later];
  const at = base + 13 * hourMs;
  const until = at + hourMs;
  const evicted = queuedReportKey(report(base - hourMs));

  const backoffs = new Map([
    [queuedReportKey(first), { failures: 1, until }],
    [evicted, { failures: 2, until }],
  ]);

  expect(nextReports(queued, { backoffs, at })).toEqual(later);
  expect(backoffs.has(evicted)).toBe(false);
  expect(nextReports(queued, { backoffs, at: until })).toEqual(queued.slice(0, -1));
});

test("a reopened queue expires Reports by hour without dropping newer ones", () => {
  const path = join(tempDir(), "reports.json");
  const queue = reportQueue(path);
  const aWeek = 7 * 24 * hourMs;
  queue.enqueue(report(base), base);
  const recent = report(base + hourMs);
  queue.enqueue(recent, base + hourMs);

  expect(reportQueue(path).read(base + aWeek).reports).toEqual([recent]);
  expect(reportQueue(path).read(base + aWeek + hourMs)).toMatchObject({ reports: [], last: null });
});
