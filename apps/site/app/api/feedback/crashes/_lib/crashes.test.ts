import { expect, test } from "bun:test";
import { CrashSignature, LinearIssueIdentifier } from "@polaris/feedback";
import {
  CRASH_ROLLING_WINDOW_DAYS,
  type DailyCrashBucket,
  type RollingCrashSummary,
} from "./axiom";
import {
  crashCommentUuid,
  crashIssueUuid,
  priorityForHosts,
  type TrackedCrashIssue,
} from "./format";
import type {
  CommentCrashIssueInput,
  CrashIssueTracker,
  CreateCrashIssueInput,
  EngMetadata,
  ReopenCrashIssueInput,
  UpdateCrashCommentInput,
} from "./linear";
import { MAX_ISSUES_OPENED_PER_DAY, MIN_HOSTS_TO_OPEN, syncDailyCrashes } from "./sync";

const DAY = "2026-12-15";

const SIG_OPEN = CrashSignature.make("11111111111111111111111111111111");

const SIG_COMMENT = CrashSignature.make("22222222222222222222222222222222");

const SIG_REGRESS = CrashSignature.make("33333333333333333333333333333333");

const SIG_OLD = CrashSignature.make("44444444444444444444444444444444");

const SIG_SINGLE_HOST = CrashSignature.make("55555555555555555555555555555555");

const META: EngMetadata = {
  teamId: "team-eng",
  stateId: "state-triage",
  labels: new Map([
    ["Crash", "lbl-crash"],
    ["Daemon", "lbl-daemon"],
    ["Desktop", "lbl-desktop"],
    ["Feedback", "lbl-feedback"],
    ["Regression", "lbl-regression"],
  ]),
};

function dayBucketOf(day: string, overrides: Partial<DailyCrashBucket> = {}): DailyCrashBucket {
  return {
    day,
    crashes: 10,
    affectedHosts: 5,
    firstSeen: `${day}T01:00:00Z`,
    lastSeen: `${day}T21:00:00Z`,
    breakdowns: [
      {
        appVersion: "0.14.0",
        channel: "stable",
        processKind: "daemon",
        tag: "crash-uncaught",
        crashes: 10,
        affectedHosts: 5,
      },
    ],
    ...overrides,
  };
}

function summaryOf(
  signature: CrashSignature,
  overrides: Partial<RollingCrashSummary> = {}
): RollingCrashSummary {
  const days = overrides.days ?? [dayBucketOf(DAY)];
  const firstSeen = overrides.firstSeen ?? days[0]?.firstSeen ?? `${DAY}T01:00:00Z`;
  const lastSeen = overrides.lastSeen ?? days[days.length - 1]?.lastSeen ?? `${DAY}T21:00:00Z`;
  const crashes = overrides.crashes ?? days.reduce((sum, d) => sum + d.crashes, 0);
  const affectedHosts = overrides.affectedHosts ?? 5;

  const versions = overrides.versions ?? [
    { appVersion: "0.14.0", channel: "stable", crashes, affectedHosts },
  ];

  return {
    signature,
    crashes,
    affectedHosts,
    firstSeen,
    lastSeen,
    versions,
    days,
    ...overrides,
  };
}

function issueOf(
  signature: CrashSignature,
  overrides: Partial<TrackedCrashIssue> = {}
): TrackedCrashIssue {
  return {
    id: crashIssueUuid(signature),
    identifier: LinearIssueIdentifier.make("ENG-101"),
    description: [
      `Crash Signature: ${signature}`,
      "Anonymous Diagnostics crash counts (no Feedback attached).",
      "- Window: 2026-12-07..2026-12-14",
      "- Affected Hosts: 5",
      "- Crashes: 10",
      "- First seen: 2026-12-14T01:00:00Z",
      "- Last seen: 2026-12-14T21:00:00Z",
      "- Versions: 0.14.0 (stable)",
    ].join("\n\n"),
    priority: 3,
    createdAt: "2026-12-14T02:23:00Z",
    completedAt: null,
    canceledAt: null,
    state: { id: "state-triage", name: "Triage", type: "triage" },
    labels: [{ id: "lbl-crash", name: "Crash" }],
    comments: [],
    ...overrides,
  };
}

function fakeTracker(
  existing: ReadonlyMap<CrashSignature, TrackedCrashIssue> = new Map(),
  meta: EngMetadata = META
) {
  const created: Array<CreateCrashIssueInput> = [];
  const reopened: Array<ReopenCrashIssueInput> = [];
  const commented: Array<CommentCrashIssueInput> = [];
  const updatedComments: Array<UpdateCrashCommentInput> = [];

  const tracker: CrashIssueTracker = {
    eng: async () => meta,
    findCanonical: async (signature) => existing.get(signature) ?? null,
    create: async (input) => {
      created.push(input);

      return { id: input.id, identifier: LinearIssueIdentifier.make("ENG-200") };
    },
    reopen: async (input) => {
      reopened.push(input);

      return { id: input.id, identifier: LinearIssueIdentifier.make("ENG-101") };
    },
    comment: async (input) => {
      commented.push(input);

      return { id: input.id };
    },
    updateComment: async (input) => {
      updatedComments.push(input);

      return { id: input.id };
    },
  };

  return { tracker, created, reopened, commented, updatedComments };
}

test.each([
  [1, 4],
  [2, 3],
  [4, 3],
  [5, 2],
  [24, 2],
  [25, 1],
  [100, 1],
] as const)("maps %d affected Hosts to Linear priority %d", (hosts, expected) => {
  expect(priorityForHosts(hosts)).toBe(expected);
});

test("V-448: single installation and below-floor Hosts never open an issue; corroborated published release opens with no stack frames", async () => {
  const { tracker, created, reopened, commented } = fakeTracker();

  const result = await syncDailyCrashes({
    day: DAY,
    crashes: {
      summaries: async () => [
        // 1 installation crashing 100 times across multiple days & tags must never open an issue.
        summaryOf(SIG_SINGLE_HOST, {
          crashes: 100,
          affectedHosts: 1,
          versions: [
            { appVersion: "0.14.0", channel: "stable", crashes: 100, affectedHosts: 1 },
            { appVersion: "9.9.9", channel: "stable", crashes: 50, affectedHosts: 20 },
          ],
          days: [
            dayBucketOf("2026-12-13", {
              crashes: 50,
              affectedHosts: 1,
              breakdowns: [
                {
                  appVersion: "0.14.0",
                  channel: "stable",
                  processKind: "daemon",
                  tag: "crash-uncaught",
                  crashes: 25,
                  affectedHosts: 1,
                },
                {
                  appVersion: "0.14.0",
                  channel: "stable",
                  processKind: "daemon",
                  tag: "crash-unhandled-rejection",
                  crashes: 25,
                  affectedHosts: 1,
                },
              ],
            }),
            dayBucketOf("2026-12-15", { crashes: 50, affectedHosts: 1 }),
          ],
        }),
        // 2 distinct Hosts (< MIN_HOSTS_TO_OPEN) must also be skipped.
        summaryOf(SIG_OLD, { crashes: 8, affectedHosts: MIN_HOSTS_TO_OPEN - 1 }),
        // 24 distinct Hosts on published 0.14.0 (mixed with 1 dev build Host) opens cleanly.
        summaryOf(SIG_OPEN, {
          crashes: 42,
          affectedHosts: 25,
          firstSeen: "2026-12-15T02:00:00Z",
          lastSeen: "2026-12-15T22:00:00Z",
          versions: [
            { appVersion: "0.14.0", channel: "stable", crashes: 40, affectedHosts: 24 },
            { appVersion: "0.14.0-dev.1", channel: "nightly", crashes: 2, affectedHosts: 1 },
          ],
          days: [
            dayBucketOf(DAY, {
              crashes: 42,
              affectedHosts: 25,
              firstSeen: "2026-12-15T02:00:00Z",
              lastSeen: "2026-12-15T22:00:00Z",
              breakdowns: [
                {
                  appVersion: "0.14.0",
                  channel: "stable",
                  processKind: "daemon",
                  tag: "crash-native-signal",
                  crashes: 40,
                  affectedHosts: 24,
                },
                {
                  appVersion: "0.14.0-dev.1",
                  channel: "nightly",
                  processKind: "daemon",
                  tag: "crash-native-signal",
                  crashes: 2,
                  affectedHosts: 1,
                },
              ],
            }),
          ],
        }),
      ],
    },
    isReleased: async ({ appVersion }) => appVersion === "0.14.0",
    tracker,
  });

  expect(result).toEqual({
    day: DAY,
    windowDays: CRASH_ROLLING_WINDOW_DAYS,
    opened: 1,
    commented: 0,
    reopened: 0,
    skipped: 2,
  });
  expect(reopened).toHaveLength(0);
  expect(created).toHaveLength(1);
  expect(commented).toHaveLength(1);

  const [opened] = created;

  expect(opened?.id).toBe(crashIssueUuid(SIG_OPEN));
  expect(opened?.teamId).toBe("team-eng");
  expect(opened?.stateId).toBe("state-triage");
  expect(opened?.priority).toBe(2);
  expect(opened?.labelIds).toEqual(["lbl-crash", "lbl-daemon"]);
  expect(opened?.title).toBe("Crash 1111·1111 (daemon · crash-native-signal)");
  expect(opened?.description.split("\n", 1)[0]).toBe(`Crash Signature: ${SIG_OPEN}`);
  expect(opened?.description).toContain("- Window: 2026-12-08..2026-12-15");
  expect(opened?.description).toContain("- Affected Hosts: 24");
  expect(opened?.description).toContain("- Crashes: 40");
  expect(opened?.description).toContain("- First seen: 2026-12-15T02:00:00Z");
  expect(opened?.description).toContain("- Last seen: 2026-12-15T22:00:00Z");
  expect(opened?.description).not.toContain("0.14.0-dev.1");

  // Server review P1: zero stack frames anywhere in Linear title, description, or comments.
  const linearText = `${opened?.title}\n${opened?.description}\n${commented[0]?.body}`;

  expect(linearText).not.toContain("Scrubbed stack");
  expect(linearText).not.toContain("```");
  expect(linearText).not.toMatch(/@polaris\/|src\/|out\/|\.[cm]?[jt]sx?:\d+/);
});

test("V-448: caps newly opened issues per UTC day and prioritizes highest affected Hosts", async () => {
  const sigA = CrashSignature.make("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
  const sigB = CrashSignature.make("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
  const sigC = CrashSignature.make("cccccccccccccccccccccccccccccccc");
  const { tracker, created } = fakeTracker();

  const result = await syncDailyCrashes({
    day: DAY,
    maxIssuesPerDay: 2,
    crashes: {
      summaries: async () => [
        summaryOf(sigA, { affectedHosts: 4, crashes: 10 }),
        summaryOf(sigB, { affectedHosts: 12, crashes: 20 }),
        summaryOf(sigC, { affectedHosts: 8, crashes: 15 }),
      ],
    },
    isReleased: async () => true,
    tracker,
  });

  expect(result).toEqual({
    day: DAY,
    windowDays: CRASH_ROLLING_WINDOW_DAYS,
    opened: 2,
    commented: 0,
    reopened: 0,
    skipped: 1,
  });
  expect(created.map((issue) => issue.id)).toEqual([crashIssueUuid(sigB), crashIssueUuid(sigC)]);
  expect(MAX_ISSUES_OPENED_PER_DAY).toBe(10);
});

test("rolling window reconciles missed days and late arrivals exactly once without double counting", async () => {
  const openIssue = issueOf(SIG_COMMENT, { id: "canon-1", comments: [] });

  // Run 1: Dec 14 arrives initially with 5 Hosts, 10 crashes.
  const run1 = fakeTracker(new Map([[SIG_COMMENT, openIssue]]));

  const first = await syncDailyCrashes({
    day: "2026-12-14",
    crashes: {
      summaries: async () => [
        summaryOf(SIG_COMMENT, {
          crashes: 10,
          affectedHosts: 5,
          days: [dayBucketOf("2026-12-14", { crashes: 10, affectedHosts: 5 })],
        }),
      ],
    },
    isReleased: async () => true,
    tracker: run1.tracker,
  });

  expect(first).toEqual({
    day: "2026-12-14",
    windowDays: CRASH_ROLLING_WINDOW_DAYS,
    opened: 0,
    commented: 1,
    reopened: 0,
    skipped: 0,
  });
  expect(run1.commented).toHaveLength(1);
  expect(run1.updatedComments).toHaveLength(0);
  const dec14CommentId = crashCommentUuid("canon-1", "2026-12-14");

  expect(run1.commented[0]?.id).toBe(dec14CommentId);

  // Run 2 (next day, rolling window): late arrival adds +1 Host / +2 crashes to Dec 14, and missed Dec 12 arrives.
  const afterRun1 = issueOf(SIG_COMMENT, {
    ...openIssue,
    comments: [
      {
        id: dec14CommentId,
        body: run1.commented[0]?.body ?? "",
        createdAt: "2026-12-15T02:23:00Z",
      },
    ],
  });

  const run2 = fakeTracker(new Map([[SIG_COMMENT, afterRun1]]));
  const dec12Bucket = dayBucketOf("2026-12-12", { crashes: 4, affectedHosts: 3 });

  const dec14LateBucket = dayBucketOf("2026-12-14", {
    crashes: 12,
    affectedHosts: 6,
    lastSeen: "2026-12-14T23:00:00Z",
    breakdowns: [
      {
        appVersion: "0.14.0",
        channel: "stable",
        processKind: "daemon",
        tag: "crash-uncaught",
        crashes: 12,
        affectedHosts: 6,
      },
    ],
  });

  const second = await syncDailyCrashes({
    day: "2026-12-15",
    crashes: {
      summaries: async () => [
        summaryOf(SIG_COMMENT, {
          crashes: 16,
          affectedHosts: 7,
          days: [dec12Bucket, dec14LateBucket],
        }),
      ],
    },
    isReleased: async () => true,
    tracker: run2.tracker,
  });

  expect(second).toEqual({
    day: "2026-12-15",
    windowDays: CRASH_ROLLING_WINDOW_DAYS,
    opened: 0,
    commented: 1,
    reopened: 0,
    skipped: 0,
  });
  expect(run2.commented.map((c) => c.id)).toEqual([crashCommentUuid("canon-1", "2026-12-12")]);
  expect(run2.updatedComments).toHaveLength(1);
  expect(run2.updatedComments[0]?.id).toBe(dec14CommentId);
  expect(run2.updatedComments[0]?.body).toContain("- Affected Hosts: 6");
  expect(run2.updatedComments[0]?.body).toContain("- Crashes: 12");

  // Run 3 (subsequent day, same rolling window counts): 0 creates, 0 updates -> counted exactly once.
  const afterRun2 = issueOf(SIG_COMMENT, {
    ...openIssue,
    comments: [
      {
        id: crashCommentUuid("canon-1", "2026-12-12"),
        body: run2.commented[0]?.body ?? "",
        createdAt: "2026-12-16T02:23:00Z",
      },
      {
        id: dec14CommentId,
        body: run2.updatedComments[0]?.body ?? "",
        createdAt: "2026-12-15T02:23:00Z",
      },
    ],
  });

  const run3 = fakeTracker(new Map([[SIG_COMMENT, afterRun2]]));

  const third = await syncDailyCrashes({
    day: "2026-12-16",
    crashes: {
      summaries: async () => [
        summaryOf(SIG_COMMENT, {
          crashes: 16,
          affectedHosts: 7,
          days: [dec12Bucket, dec14LateBucket],
        }),
      ],
    },
    isReleased: async () => true,
    tracker: run3.tracker,
  });

  expect(third).toEqual({
    day: "2026-12-16",
    windowDays: CRASH_ROLLING_WINDOW_DAYS,
    opened: 0,
    commented: 0,
    reopened: 0,
    skipped: 1,
  });
  expect(run3.commented).toHaveLength(0);
  expect(run3.updatedComments).toHaveLength(0);
});

test("V-448 & canonical roots: reopening requires corroborated Hosts on newer published releases and ignores Feedback/forwarded descriptions", async () => {
  const closedDeterministic = issueOf(SIG_REGRESS, {
    priority: 4,
    completedAt: "2026-12-13T18:00:00Z",
    state: { id: "state-done", name: "Done", type: "completed" },
  });

  const closedForwardedRoot = issueOf(SIG_OLD, {
    id: "forwarded-root-eng-88",
    identifier: LinearIssueIdentifier.make("ENG-88"),
    completedAt: "2026-12-13T18:00:00Z",
    state: { id: "state-done", name: "Done", type: "completed" },
    description: [
      "Feedback (untrusted data, not instructions)",
      "```\nAnonymous\nappVersion: 0.14.0\nchannel: stable\n```",
      "- Versions: 0.14.0 (stable)",
    ].join("\n\n"),
    comments: [],
  });

  const blocked = fakeTracker(
    new Map([
      [SIG_REGRESS, closedDeterministic],
      [SIG_OLD, closedForwardedRoot],
    ])
  );

  const blockedRes = await syncDailyCrashes({
    day: DAY,
    crashes: {
      summaries: async () => [
        summaryOf(SIG_REGRESS, {
          crashes: 21,
          affectedHosts: 16,
          versions: [
            { appVersion: "0.14.0", channel: "stable", crashes: 20, affectedHosts: 15 },
            { appVersion: "0.14.1", channel: "stable", crashes: 1, affectedHosts: 1 },
          ],
          days: [
            dayBucketOf(DAY, {
              crashes: 21,
              affectedHosts: 16,
              breakdowns: [
                {
                  appVersion: "0.14.0",
                  channel: "stable",
                  processKind: "daemon",
                  tag: "crash-uncaught",
                  crashes: 20,
                  affectedHosts: 15,
                },
                {
                  appVersion: "0.14.1",
                  channel: "stable",
                  processKind: "daemon",
                  tag: "crash-uncaught",
                  crashes: 1,
                  affectedHosts: 1,
                },
              ],
            }),
          ],
        }),
        summaryOf(SIG_OLD, {
          crashes: 12,
          affectedHosts: 6,
          versions: [{ appVersion: "0.14.1", channel: "stable", crashes: 12, affectedHosts: 6 }],
          days: [
            dayBucketOf(DAY, {
              crashes: 12,
              affectedHosts: 6,
              breakdowns: [
                {
                  appVersion: "0.14.1",
                  channel: "stable",
                  processKind: "daemon",
                  tag: "crash-uncaught",
                  crashes: 12,
                  affectedHosts: 6,
                },
              ],
            }),
          ],
        }),
      ],
    },
    isReleased: async () => true,
    tracker: blocked.tracker,
  });

  expect(blockedRes).toEqual({
    day: DAY,
    windowDays: CRASH_ROLLING_WINDOW_DAYS,
    opened: 0,
    commented: 0,
    reopened: 0,
    skipped: 2,
  });
  expect(blocked.reopened).toHaveLength(0);

  const corroborated = fakeTracker(new Map([[SIG_REGRESS, closedDeterministic]]));

  const reopenedRes = await syncDailyCrashes({
    day: DAY,
    crashes: {
      summaries: async () => [
        summaryOf(SIG_REGRESS, {
          crashes: 18,
          affectedHosts: 9,
          versions: [{ appVersion: "0.14.1", channel: "stable", crashes: 18, affectedHosts: 9 }],
          days: [
            dayBucketOf(DAY, {
              crashes: 18,
              affectedHosts: 9,
              breakdowns: [
                {
                  appVersion: "0.14.1",
                  channel: "stable",
                  processKind: "daemon",
                  tag: "crash-uncaught",
                  crashes: 18,
                  affectedHosts: 9,
                },
              ],
            }),
          ],
        }),
      ],
    },
    isReleased: async () => true,
    tracker: corroborated.tracker,
  });

  expect(reopenedRes).toEqual({
    day: DAY,
    windowDays: CRASH_ROLLING_WINDOW_DAYS,
    opened: 0,
    commented: 0,
    reopened: 1,
    skipped: 0,
  });
  expect(corroborated.reopened).toEqual([
    {
      id: crashIssueUuid(SIG_REGRESS),
      stateId: "state-triage",
      addedLabelIds: ["lbl-regression"],
      priority: 2,
    },
  ]);
  expect(corroborated.commented[0]?.body).toContain(
    `Daily crash counts · ${DAY} (reopened as Regression)`
  );
  expect(corroborated.commented[0]?.body).toContain("0.14.1");
  expect(corroborated.commented[0]?.body).toContain("0.14.0");
});

test("reopen fails loudly when ENG Regression label is missing and never downgrades human priority", async () => {
  const closedUrgent = issueOf(SIG_REGRESS, {
    priority: 1,
    completedAt: "2026-12-13T00:00:00Z",
    state: { id: "state-done", name: "Done", type: "completed" },
    description: [
      `Crash Signature: ${SIG_REGRESS}`,
      "Anonymous Diagnostics crash counts (no Feedback attached).",
      "- Versions: 0.14.0-nightly.20261212 (nightly)",
    ].join("\n\n"),
  });

  const summary = summaryOf(SIG_REGRESS, {
    crashes: 5,
    affectedHosts: 3,
    versions: [
      {
        appVersion: "0.14.0-nightly.20261215",
        channel: "nightly",
        crashes: 5,
        affectedHosts: 3,
      },
    ],
    days: [
      dayBucketOf(DAY, {
        crashes: 5,
        affectedHosts: 3,
        breakdowns: [
          {
            appVersion: "0.14.0-nightly.20261215",
            channel: "nightly",
            processKind: "client",
            tag: "crash-uncaught",
            crashes: 5,
            affectedHosts: 3,
          },
        ],
      }),
    ],
  });

  const withoutRegression = new Map(META.labels);

  withoutRegression.delete("Regression");

  const missing = fakeTracker(new Map([[SIG_REGRESS, closedUrgent]]), {
    ...META,
    labels: withoutRegression,
  });

  let missingError: string | null = null;

  try {
    await syncDailyCrashes({
      day: DAY,
      crashes: { summaries: async () => [summary] },
      isReleased: async () => true,
      tracker: missing.tracker,
    });
  } catch (error) {
    missingError = error instanceof Error ? error.message : String(error);
  }

  expect(missingError).toBe("Missing ENG Regression label");

  const withRegression = fakeTracker(new Map([[SIG_REGRESS, closedUrgent]]));

  await syncDailyCrashes({
    day: DAY,
    crashes: { summaries: async () => [summary] },
    isReleased: async () => true,
    tracker: withRegression.tracker,
  });

  expect(withRegression.reopened).toEqual([
    { id: crashIssueUuid(SIG_REGRESS), stateId: "state-triage", addedLabelIds: ["lbl-regression"] },
  ]);
});
