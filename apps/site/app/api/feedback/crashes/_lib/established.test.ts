import { expect, test } from "bun:test";
import { crashIssueUuid } from "./format";
import { MIN_HOSTS_TO_OPEN, syncDailyCrashes } from "./sync";
import {
  closedIssueOf,
  DAY,
  fakeTracker,
  newerReleaseSummary,
  SIG_OLD,
  SIG_OPEN,
  SIG_REGRESS,
  SIG_SINGLE_HOST,
  summaryOf,
} from "./test-fixtures";

test("V-459/V-463: only established Hosts open or reopen issues, and the cron never sets Urgent", async () => {
  const { tracker, created, reopened } = fakeTracker(
    new Map([[SIG_REGRESS, closedIssueOf(SIG_REGRESS, "completed")]])
  );

  const result = await syncDailyCrashes({
    day: DAY,
    crashes: {
      summaries: async () => [
        summaryOf(SIG_SINGLE_HOST, { affectedHosts: 40, establishedHosts: 0 }),
        summaryOf(SIG_OPEN, { affectedHosts: 30, establishedHosts: 30 }),
        newerReleaseSummary(SIG_REGRESS, 30, MIN_HOSTS_TO_OPEN - 1),
      ],
    },
    isReleased: async () => true,
    tracker,
  });

  expect(created.map((issue) => [issue.id, issue.priority])).toEqual([
    [crashIssueUuid(SIG_OPEN), 2],
  ]);
  expect(created[0]?.description).toContain("- Established Hosts: 30");
  expect(reopened).toEqual([]);
  expect(result).toMatchObject({ opened: 1, reopened: 0, skipped: 2 });
});

test("V-463: canceled issues are never reopened, and reopens share the daily cap with new issues", async () => {
  const sigCanceled = SIG_OLD;

  const { tracker, created, reopened } = fakeTracker(
    new Map([
      [sigCanceled, closedIssueOf(sigCanceled, "canceled")],
      [SIG_REGRESS, closedIssueOf(SIG_REGRESS, "completed")],
    ])
  );

  const result = await syncDailyCrashes({
    day: DAY,
    maxIssuesPerDay: 1,
    crashes: {
      summaries: async () => [
        newerReleaseSummary(sigCanceled, 20, 20),
        newerReleaseSummary(SIG_REGRESS, 8, 8),
        summaryOf(SIG_OPEN, { affectedHosts: 12, establishedHosts: 12 }),
      ],
    },
    isReleased: async () => true,
    tracker,
  });

  expect(created.map((issue) => issue.id)).toEqual([crashIssueUuid(SIG_OPEN)]);
  expect(reopened).toEqual([]);
  expect(result).toMatchObject({ opened: 1, reopened: 0, skipped: 2 });
});
