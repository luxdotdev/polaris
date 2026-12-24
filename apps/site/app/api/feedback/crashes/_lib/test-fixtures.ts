import { CrashSignature, LinearIssueIdentifier } from "@polaris/feedback";
import type { CrashRegistration, DailyCrashBucket, RollingCrashSummary } from "./axiom";
import { crashIssueUuid, type TrackedCrashIssue } from "./format";
import type {
  CommentCrashIssueInput,
  CrashIssueTracker,
  CreateCrashIssueInput,
  EngMetadata,
  ReopenCrashIssueInput,
  UpdateCrashCommentInput,
} from "./linear";

export const DAY = "2026-12-15";

export const SIG_OPEN = CrashSignature.make("11111111111111111111111111111111");

export const SIG_COMMENT = CrashSignature.make("22222222222222222222222222222222");

export const SIG_REGRESS = CrashSignature.make("33333333333333333333333333333333");

export const SIG_OLD = CrashSignature.make("44444444444444444444444444444444");

export const SIG_SINGLE_HOST = CrashSignature.make("55555555555555555555555555555555");

export const META: EngMetadata = {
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

export function dayBucketOf(
  day: string,
  overrides: Partial<DailyCrashBucket> = {}
): DailyCrashBucket {
  return {
    day,
    crashes: 10,
    affectedHosts: 5,
    firstSeen: `${day}T01:00:00Z`,
    lastSeen: `${day}T21:00:00Z`,
    truncated: false,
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

export const registeredOn = (
  days: ReadonlyArray<number>,
  version: Omit<CrashRegistration, "day"> = { appVersion: "0.14.0", channel: "stable" }
): ReadonlyArray<CrashRegistration> => days.map((day) => ({ ...version, day }));

export function summaryOf(
  signature: CrashSignature,
  overrides: Partial<RollingCrashSummary> = {}
): RollingCrashSummary {
  const days = overrides.days ?? [dayBucketOf(DAY)];
  const firstSeen = overrides.firstSeen ?? days[0]?.firstSeen ?? `${DAY}T01:00:00Z`;
  const lastSeen = overrides.lastSeen ?? days[days.length - 1]?.lastSeen ?? `${DAY}T21:00:00Z`;
  const crashes = overrides.crashes ?? days.reduce((sum, d) => sum + d.crashes, 0);
  const affectedHosts = overrides.affectedHosts ?? 5;
  const establishedHosts = overrides.establishedHosts ?? affectedHosts;

  const versions = overrides.versions ?? [
    { appVersion: "0.14.0", channel: "stable", crashes, affectedHosts, establishedHosts },
  ];

  const registrations =
    overrides.registrations ??
    versions.flatMap(({ appVersion, channel, establishedHosts: hosts }) =>
      registeredOn(
        Array.from({ length: Math.min(hosts, 5) }, (_, day) => day),
        {
          appVersion,
          channel,
        }
      )
    );

  return {
    signature,
    crashes,
    affectedHosts,
    establishedHosts,
    registrations,
    // Each Host reported nothing else, so its registration day counts in full.
    weight: new Set(registrations.map((row) => row.day)).size,
    firstSeen,
    lastSeen,
    versions,
    days,
    ...overrides,
  };
}

export function issueOf(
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

export function fakeTracker(
  existing: ReadonlyMap<CrashSignature, TrackedCrashIssue> = new Map(),
  meta: EngMetadata = META
) {
  const created: Array<CreateCrashIssueInput> = [];
  const reopened: Array<ReopenCrashIssueInput> = [];
  const commented: Array<CommentCrashIssueInput> = [];
  const updatedComments: Array<UpdateCrashCommentInput> = [];

  const tracker: CrashIssueTracker = {
    eng: async () => meta,
    signatures: async () =>
      [...existing].map(([signature, { state }]) => ({
        signature,
        canceled: state.type === "canceled",
      })),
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

export function closedIssueOf(
  signature: CrashSignature,
  type: "completed" | "canceled",
  recordedVersion = "0.14.0"
): TrackedCrashIssue {
  return issueOf(signature, {
    completedAt: type === "completed" ? "2026-12-10T00:00:00Z" : null,
    canceledAt: type === "canceled" ? "2026-12-10T00:00:00Z" : null,
    state: { id: `state-${type}`, name: type, type },
    description: [
      `Crash Signature: ${signature}`,
      "Anonymous Diagnostics crash counts (no Feedback attached).",
      `- Versions: ${recordedVersion} (stable)`,
    ].join("\n\n"),
  });
}

export function newerReleaseSummary(
  signature: CrashSignature,
  affectedHosts: number,
  establishedHosts: number
): RollingCrashSummary {
  return summaryOf(signature, {
    affectedHosts,
    establishedHosts,
    versions: [
      { appVersion: "0.14.1", channel: "stable", crashes: 30, affectedHosts, establishedHosts },
    ],
  });
}
