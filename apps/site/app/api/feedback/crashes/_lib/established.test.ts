import { expect, test } from "bun:test";
import { CrashSignature } from "@polaris/feedback";
import type { RollingCrashSummary } from "./axiom";
import { crashIssueUuid } from "./format";
import { MIN_HOSTS_TO_OPEN, syncDailyCrashes } from "./sync";
import {
  closedIssueOf,
  DAY,
  fakeTracker,
  newerReleaseSummary,
  registeredOn,
  SIG_COMMENT,
  SIG_OLD,
  SIG_OPEN,
  SIG_REGRESS,
  SIG_SINGLE_HOST,
  summaryOf,
} from "./test-fixtures";

test("V-459/V-463: only established Hosts open or reopen issues, and priority stops at Medium", async () => {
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
    [crashIssueUuid(SIG_OPEN), 3],
  ]);
  expect(created[0]?.description).toContain("- Established Hosts: 30");
  expect(reopened).toEqual([]);
  expect(result).toMatchObject({ opened: 1, reopened: 0, skipped: 2 });
});

test("V-463/V-487: canceled issues never reopen, and new issues and reopens have separate daily caps", async () => {
  const sigCanceled = SIG_OLD;

  const { tracker, created, reopened } = fakeTracker(
    new Map([
      [sigCanceled, closedIssueOf(sigCanceled, "canceled")],
      [SIG_REGRESS, closedIssueOf(SIG_REGRESS, "completed")],
      [SIG_COMMENT, closedIssueOf(SIG_COMMENT, "completed")],
    ])
  );

  const result = await syncDailyCrashes({
    day: DAY,
    maxOpenedPerDay: 1,
    maxReopenedPerDay: 1,
    crashes: {
      summaries: async () => [
        newerReleaseSummary(sigCanceled, 20, 20),
        newerReleaseSummary(SIG_REGRESS, 8, 8),
        newerReleaseSummary(SIG_COMMENT, 7, 7),
        summaryOf(SIG_OPEN, { affectedHosts: 12, establishedHosts: 12 }),
        summaryOf(SIG_SINGLE_HOST, { affectedHosts: 11, establishedHosts: 11 }),
      ],
    },
    isReleased: async () => true,
    tracker,
  });

  expect(created.map((issue) => issue.id)).toEqual([crashIssueUuid(SIG_OPEN)]);
  expect(reopened.map((issue) => issue.id)).toEqual([crashIssueUuid(SIG_REGRESS)]);
  expect(result).toMatchObject({ opened: 1, reopened: 1, skipped: 3 });
});

const run = (
  summaries: ReadonlyArray<RollingCrashSummary>,
  tracker: ReturnType<typeof fakeTracker>["tracker"],
  released = "0.14"
) =>
  syncDailyCrashes({
    day: DAY,
    crashes: { summaries: async () => summaries },
    isReleased: async ({ appVersion }) => appVersion.startsWith(released),
    tracker,
  });

test("V-487/V-459/V-484: a batch registered over fewer than three days neither opens nor reopens", async () => {
  const closed = () => new Map([[SIG_REGRESS, closedIssueOf(SIG_REGRESS, "completed")]]);

  const batch = (days: ReadonlyArray<number>) => [
    summaryOf(SIG_OPEN, { affectedHosts: 120, registrations: registeredOn(days) }),
    {
      ...newerReleaseSummary(SIG_REGRESS, 120, 120),
      registrations: registeredOn(days, { appVersion: "0.14.1", channel: "stable" }),
    },
  ];

  const refused = fakeTracker(closed());
  expect(await run(batch([9, 9, 8]), refused.tracker)).toMatchObject({ skipped: 2 });
  expect([refused.created, refused.reopened]).toEqual([[], []]);

  const spread = fakeTracker(closed());
  expect(await run(batch([9, 8, 7]), spread.tracker)).toMatchObject({ opened: 1, reopened: 1 });
});

test("V-487: days from an unpublished version, or one no newer than the closed issue, don't count", async () => {
  const { tracker, created, reopened } = fakeTracker(
    new Map([[SIG_REGRESS, closedIssueOf(SIG_REGRESS, "completed")]])
  );

  const days = (first: string, second: string) => [
    ...registeredOn([9], { appVersion: first, channel: "stable" }),
    ...registeredOn([8, 7, 6], { appVersion: second, channel: "stable" }),
  ];

  const result = await run(
    [
      summaryOf(SIG_OPEN, { affectedHosts: 9, registrations: days("0.14.0", "9.9.9") }),
      { ...newerReleaseSummary(SIG_REGRESS, 9, 9), registrations: days("0.14.1", "0.14.0") },
    ],
    tracker
  );

  expect([created, reopened]).toEqual([[], []]);
  expect(result).toMatchObject({ skipped: 2 });
});

test("V-463/V-487: a crash on Hosts registered over more days goes ahead of a bigger batch", async () => {
  const { tracker, created } = fakeTracker();

  const junk = Array.from({ length: 10 }, (_, i) =>
    summaryOf(CrashSignature.make((i + 1).toString(16).padStart(32, "0")), {
      affectedHosts: 120,
      registrations: registeredOn([9, 8, 7]),
    })
  );

  const real = summaryOf(SIG_OPEN, {
    affectedHosts: 4,
    registrations: registeredOn([1, 2, 3, 4]),
  });

  await run([...junk, real], tracker);

  expect(created[0]?.id).toBe(crashIssueUuid(SIG_OPEN));
});
