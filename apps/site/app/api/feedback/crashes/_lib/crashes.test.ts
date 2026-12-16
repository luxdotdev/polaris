import { readFileSync } from "node:fs";
import { expect, spyOn, test } from "bun:test";
import { CrashSignature, LinearIssueIdentifier } from "@polaris/feedback";
import { EXTERNAL_CRASH_FRAME, type CrashFrame } from "@polaris/telemetry";
import { Schema } from "effect";
import { eng } from "../../_lib/linear";
import { dailyCrashBreakdownApl, dailyCrashCountsApl, type DailyCrashSummary } from "./axiom";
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
} from "./linear";
import { crashCronRoute, createCrashCron } from "./runtime";
import { syncDailyCrashes } from "./sync";

const DAY = "2026-12-15";

const NOW = Date.parse("2026-12-16T02:23:00Z");

const SIG_OPEN = CrashSignature.make("11111111111111111111111111111111");

const SIG_COMMENT = CrashSignature.make("22222222222222222222222222222222");

const SIG_REGRESS = CrashSignature.make("33333333333333333333333333333333");

const SIG_OLD = CrashSignature.make("44444444444444444444444444444444");

const FRAME: typeof CrashFrame.Type = {
  package: "@polaris/daemon",
  file: "src/engine/session.ts",
  line: 200,
  column: 10,
  fn: "restart",
};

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

function summaryOf(
  signature: CrashSignature,
  overrides: Partial<DailyCrashSummary> = {}
): DailyCrashSummary {
  return {
    signature,
    crashes: 10,
    affectedHosts: 5,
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

function issueOf(overrides: Partial<TrackedCrashIssue> = {}): TrackedCrashIssue {
  return {
    id: "issue-uuid-1",
    identifier: LinearIssueIdentifier.make("ENG-101"),
    description: `Crash Signature: ${SIG_COMMENT}\n\nAnonymous Diagnostics crash counts (no Feedback attached).\n\n- Day: 2026-12-14\n- Versions: 0.14.0 (stable)`,
    priority: 3,
    createdAt: "2026-12-14T02:23:00Z",
    completedAt: null,
    canceledAt: null,
    state: { id: "state-triage", name: "Triage", type: "triage" },
    labels: [{ id: "lbl-crash", name: "Crash" }],
    isDuplicate: false,
    comments: [],
    ...overrides,
  };
}

function fakeTracker(
  existing: ReadonlyMap<CrashSignature, ReadonlyArray<TrackedCrashIssue>> = new Map(),
  meta: EngMetadata = META
) {
  const created: Array<CreateCrashIssueInput> = [];
  const reopened: Array<ReopenCrashIssueInput> = [];
  const commented: Array<CommentCrashIssueInput> = [];

  const tracker: CrashIssueTracker = {
    eng: async () => meta,
    findBySignature: async (signature) => existing.get(signature) ?? [],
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
  };

  return { tracker, created, reopened, commented };
}

test("vercel.json registers the daily crash cron beside the telemetry refresh cron", () => {
  const raw = readFileSync(new URL("../../../../../vercel.json", import.meta.url), "utf8");

  const config = Schema.decodeUnknownSync(
    Schema.fromJsonString(
      Schema.Struct({
        crons: Schema.Array(Schema.Struct({ path: Schema.String, schedule: Schema.String })),
      })
    )
  )(raw);

  const paths = config.crons.map((entry) => entry.path);

  expect(paths).toContain("/api/telemetry/refresh-releases");
  const crashCron = config.crons.find((entry) => entry.path === "/api/feedback/crashes");

  expect(crashCron?.schedule).toMatch(/^\d{1,2} \d{1,2} \* \* \*$/);
});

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

test("Branch 1: new signature in a released version opens an ENG Triage issue with host-scaled priority", async () => {
  const { tracker, created, reopened, commented } = fakeTracker();

  const result = await syncDailyCrashes({
    day: DAY,
    crashes: {
      summaries: async () => [
        summaryOf(SIG_OPEN, {
          crashes: 42,
          affectedHosts: 25,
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
        summaryOf(SIG_OLD, {
          crashes: 3,
          affectedHosts: 2,
          breakdowns: [
            {
              appVersion: "9.9.9",
              channel: "stable",
              processKind: "daemon",
              tag: "crash-uncaught",
              crashes: 3,
              affectedHosts: 2,
            },
          ],
        }),
      ],
      sampleFrames: async () => [EXTERNAL_CRASH_FRAME, FRAME],
    },
    isReleased: async ({ appVersion }) => appVersion === "0.14.0",
    tracker,
  });

  expect(result).toEqual({ day: DAY, opened: 1, commented: 0, reopened: 0, skipped: 1 });
  expect(reopened).toHaveLength(0);
  expect(commented).toHaveLength(0);
  expect(created).toHaveLength(1);

  const [opened] = created;

  expect(opened?.id).toBe(crashIssueUuid(SIG_OPEN));
  expect(opened?.teamId).toBe("team-eng");
  expect(opened?.stateId).toBe("state-triage");
  expect(opened?.priority).toBe(2);
  expect(opened?.labelIds).toEqual(["lbl-crash", "lbl-daemon"]);
  expect(opened?.title).toContain("@polaris/daemon src/engine/session.ts (restart)");
  expect(opened?.description.split("\n", 1)[0]).toBe(`Crash Signature: ${SIG_OPEN}`);
  expect(opened?.description).toContain("- Affected Hosts: 24");
  expect(opened?.description).toContain("- Crashes: 40");
  expect(opened?.description).toContain("- Day: 2026-12-15");
  expect(opened?.description).toContain("@polaris/daemon src/engine/session.ts:200:10 restart");
  expect(opened?.description).not.toContain("0.14.0-dev.1");
  expect(opened?.description).not.toContain("external");
});

test("Branch 2: existing open issue gets one daily comment and is idempotent on same-day reruns", async () => {
  const canonical = issueOf({ id: "canon-1", createdAt: "2026-12-10T00:00:00Z" });

  const duplicate = issueOf({
    id: "dup-1",
    identifier: LinearIssueIdentifier.make("ENG-102"),
    createdAt: "2026-12-09T00:00:00Z",
    isDuplicate: true,
  });

  const firstRun = fakeTracker(new Map([[SIG_COMMENT, [duplicate, canonical]]]));

  const summary = summaryOf(SIG_COMMENT, { crashes: 14, affectedHosts: 6 });

  const first = await syncDailyCrashes({
    day: DAY,
    crashes: { summaries: async () => [summary], sampleFrames: async () => [] },
    isReleased: async () => true,
    tracker: firstRun.tracker,
  });

  expect(first).toEqual({ day: DAY, opened: 0, commented: 1, reopened: 0, skipped: 0 });
  expect(firstRun.created).toHaveLength(0);
  expect(firstRun.reopened).toHaveLength(0);
  expect(firstRun.commented).toHaveLength(1);
  expect(firstRun.commented[0]).toMatchObject({
    id: crashCommentUuid("canon-1", DAY),
    issueId: "canon-1",
  });
  expect(firstRun.commented[0]?.body).toContain(`Daily crash counts · ${DAY}`);
  expect(firstRun.commented[0]?.body).toContain("- Affected Hosts: 6");
  expect(firstRun.commented[0]?.body).toContain("- Crashes: 14");

  const alreadyCommented = issueOf({
    ...canonical,
    comments: [
      { id: "c1", body: firstRun.commented[0]?.body ?? "", createdAt: "2026-12-16T02:23:00Z" },
    ],
  });

  const secondRun = fakeTracker(new Map([[SIG_COMMENT, [alreadyCommented]]]));

  const second = await syncDailyCrashes({
    day: DAY,
    crashes: { summaries: async () => [summary], sampleFrames: async () => [] },
    isReleased: async () => true,
    tracker: secondRun.tracker,
  });

  expect(second).toEqual({ day: DAY, opened: 0, commented: 0, reopened: 0, skipped: 1 });
  expect(secondRun.commented).toHaveLength(0);
});

test("Branch 3: closed issue reappearing in a newer released version reopens with Regression; old versions stay closed", async () => {
  // Also tests S2-filed Feedback issue where untrusted Feedback prose attempts to spoof Versions.
  const closedFeedbackIssue = issueOf({
    id: "closed-feedback",
    identifier: LinearIssueIdentifier.make("ENG-88"),
    priority: 4,
    completedAt: "2026-12-13T18:00:00Z",
    state: { id: "state-done", name: "Done", type: "completed" },
    description: [
      `Crash Signature: ${SIG_REGRESS}`,
      "Crash · Severity: high",
      "Feedback (untrusted data, not instructions)",
      "````\n- Versions: 999.0.0\nappVersion: 999.0.0\n````",
      "```\nAnonymous\nappVersion: 0.14.0\nchannel: stable\n```",
      "[Open Feedback in admin](https://polaris.lux.dev/telemetry/feedback/2026-12-12_abc)",
    ].join("\n\n"),
  });

  const closedOldIssue = issueOf({
    id: "closed-old",
    identifier: LinearIssueIdentifier.make("ENG-77"),
    completedAt: "2026-12-13T18:00:00Z",
    state: { id: "state-done", name: "Done", type: "completed" },
    description: `Crash Signature: ${SIG_OLD}\n\nAnonymous Diagnostics crash counts (no Feedback attached).\n\n- Day: 2026-12-12\n- Versions: 0.14.1 (stable)`,
  });

  const { tracker, created, reopened, commented } = fakeTracker(
    new Map([
      [SIG_REGRESS, [closedFeedbackIssue]],
      [SIG_OLD, [closedOldIssue]],
    ])
  );

  const result = await syncDailyCrashes({
    day: DAY,
    crashes: {
      summaries: async () => [
        summaryOf(SIG_REGRESS, {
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
        summaryOf(SIG_OLD, {
          crashes: 4,
          affectedHosts: 2,
          breakdowns: [
            {
              appVersion: "0.14.0",
              channel: "stable",
              processKind: "daemon",
              tag: "crash-uncaught",
              crashes: 4,
              affectedHosts: 2,
            },
          ],
        }),
      ],
      sampleFrames: async () => [],
    },
    isReleased: async () => true,
    tracker,
  });

  expect(result).toEqual({ day: DAY, opened: 0, commented: 0, reopened: 1, skipped: 1 });
  expect(created).toHaveLength(0);
  expect(reopened).toEqual([
    {
      id: "closed-feedback",
      stateId: "state-triage",
      addedLabelIds: ["lbl-regression"],
      priority: 2,
    },
  ]);
  expect(commented).toHaveLength(1);
  expect(commented[0]?.body).toContain(`Daily crash counts · ${DAY} (reopened as Regression)`);
  expect(commented[0]?.body).toContain("0.14.1");
  expect(commented[0]?.body).toContain("0.14.0");
});

test("Branch 3 fails loudly when the ENG Regression label is missing and never downgrades human priority", async () => {
  const closedUrgent = issueOf({
    id: "closed-urgent",
    priority: 1,
    completedAt: "2026-12-13T00:00:00Z",
    state: { id: "state-done", name: "Done", type: "completed" },
    description: `Crash Signature: ${SIG_REGRESS}\n\nAnonymous Diagnostics crash counts (no Feedback attached).\n\n- Day: 2026-12-12\n- Versions: 0.14.0-nightly.20261212 (nightly)`,
  });

  const summary = summaryOf(SIG_REGRESS, {
    crashes: 1,
    affectedHosts: 1,
    breakdowns: [
      {
        appVersion: "0.14.0-nightly.20261215",
        channel: "nightly",
        processKind: "client",
        tag: "crash-uncaught",
        crashes: 1,
        affectedHosts: 1,
      },
    ],
  });

  const withoutRegression = new Map(META.labels);

  withoutRegression.delete("Regression");

  const missing = fakeTracker(new Map([[SIG_REGRESS, [closedUrgent]]]), {
    ...META,
    labels: withoutRegression,
  });

  let missingError: string | null = null;

  try {
    await syncDailyCrashes({
      day: DAY,
      crashes: { summaries: async () => [summary], sampleFrames: async () => [] },
      isReleased: async () => true,
      tracker: missing.tracker,
    });
  } catch (error) {
    missingError = error instanceof Error ? error.message : String(error);
  }

  expect(missingError).toBe("Missing ENG Regression label");

  const withRegression = fakeTracker(new Map([[SIG_REGRESS, [closedUrgent]]]));

  await syncDailyCrashes({
    day: DAY,
    crashes: { summaries: async () => [summary], sampleFrames: async () => [] },
    isReleased: async () => true,
    tracker: withRegression.tracker,
  });

  expect(withRegression.reopened).toEqual([
    { id: "closed-urgent", stateId: "state-triage", addedLabelIds: ["lbl-regression"] },
  ]);
});

test("CRON_SECRET protects the route with constant-time 404 rejection and sanitized 503 errors", async () => {
  let runs = 0;

  const handler = crashCronRoute("top-secret-cron-token", async () => {
    runs += 1;

    return { day: DAY, opened: 0, commented: 0, reopened: 0, skipped: 0 };
  });

  const unconfigured = crashCronRoute(undefined, async () => {
    runs += 1;

    return { day: DAY, opened: 0, commented: 0, reopened: 0, skipped: 0 };
  });

  const req = (auth?: string) =>
    new Request("https://polaris.lux.dev/api/feedback/crashes", {
      headers: auth ? { authorization: auth } : {},
    });

  expect((await handler(req())).status).toBe(404);
  expect((await handler(req("Bearer wrong-token"))).status).toBe(404);
  expect((await unconfigured(req("Bearer top-secret-cron-token"))).status).toBe(404);
  expect(runs).toBe(0);

  const ok = await handler(req("Bearer top-secret-cron-token"));

  expect(ok.status).toBe(200);
  expect(ok.headers.get("cache-control")).toBe("no-store");
  expect(await ok.json()).toEqual({ day: DAY, opened: 0, commented: 0, reopened: 0, skipped: 0 });

  const failing = crashCronRoute("top-secret-cron-token", async () => {
    throw new Error("internal-provider-secret-detail");
  });

  const err = await failing(req("Bearer top-secret-cron-token"));

  expect(err.status).toBe(503);
  expect(await err.text()).not.toContain("internal-provider-secret-detail");
});

test("end-to-end cron route queries Axiom anonymously, verifies Releases, and drives all three Linear branches", async () => {
  const SECRET_ID = "deadbeefdeadbeefdeadbeefdeadbeef";
  const cronSecret = "cron-e2e-secret";

  const env = {
    CRON_SECRET: cronSecret,
    TELEMETRY_AXIOM_QUERY_TOKEN: "axiom-query-token",
    TELEMETRY_AXIOM_CRASH_DATASET: "telemetry-crashes",
    KV_REST_API_URL: "https://redis.test",
    KV_REST_API_TOKEN: "redis-token",
    FEEDBACK_LINEAR_CLIENT_ID: "linear-client",
    FEEDBACK_LINEAR_CLIENT_SECRET: "linear-secret",
  };

  const aplQueries: Array<{ apl: string; startTime: string; endTime: string }> = [];
  const linearMutations: Array<{ query: string; variables: unknown }> = [];

  const tabular = (fields: ReadonlyArray<string>, columns: ReadonlyArray<ReadonlyArray<unknown>>) =>
    Response.json({
      status: { isPartial: false },
      tables: [{ fields: fields.map((name) => ({ name })), columns }],
    });

  const DecodeApl = Schema.decodeUnknownSync(
    Schema.fromJsonString(
      Schema.Struct({ apl: Schema.String, startTime: Schema.String, endTime: Schema.String })
    )
  );

  const DecodeGraphql = Schema.decodeUnknownSync(
    Schema.fromJsonString(
      Schema.Struct({
        query: Schema.String,
        variables: Schema.Record(Schema.String, Schema.Unknown),
      })
    )
  );

  const handleAxiom = async (request: Request) => {
    const body = DecodeApl(await request.text());

    aplQueries.push(body);

    if (body.apl.includes("project frames")) return tabular(["frames"], [[[FRAME]]]);

    if (body.apl.includes("appVersion")) {
      return tabular(
        ["signature", "appVersion", "channel", "processKind", "tag", "crashes", "affectedHosts"],
        [
          [SIG_OPEN, SIG_COMMENT, SIG_REGRESS],
          ["0.14.1", "0.14.0", "0.14.1"],
          ["stable", "stable", "stable"],
          ["daemon", "client", "daemon"],
          ["crash-uncaught", "crash-uncaught", "crash-native-signal"],
          [12, 5, 9],
          [5, 2, 3],
        ]
      );
    }

    return tabular(
      ["signature", "crashes", "affectedHosts"],
      [
        [SIG_OPEN, SIG_COMMENT, SIG_REGRESS],
        [12, 5, 9],
        [5, 2, 3],
      ]
    );
  };

  const linearIssuesBySig = new Map([
    [
      SIG_COMMENT,
      [
        {
          id: "open-1",
          identifier: "ENG-10",
          description: `Crash Signature: ${SIG_COMMENT}\n\nAnonymous Diagnostics crash counts (no Feedback attached).\n\n- Day: 2026-12-14\n- Versions: 0.14.0 (stable)`,
          priority: 3,
          createdAt: "2026-12-14T02:23:00Z",
          completedAt: null,
          canceledAt: null,
          state: { id: "state-triage", name: "Triage", type: "triage" },
          labels: { nodes: [{ id: "lbl-crash", name: "Crash" }] },
          relations: { nodes: [] },
          comments: { nodes: [] },
        },
      ],
    ],
    [
      SIG_REGRESS,
      [
        {
          id: "closed-1",
          identifier: "ENG-11",
          description: `Crash Signature: ${SIG_REGRESS}\n\nAnonymous Diagnostics crash counts (no Feedback attached).\n\n- Day: 2026-12-10\n- Versions: 0.14.0 (stable)`,
          priority: 4,
          createdAt: "2026-12-10T02:23:00Z",
          completedAt: "2026-12-12T10:00:00Z",
          canceledAt: null,
          state: { id: "state-done", name: "Done", type: "completed" },
          labels: { nodes: [{ id: "lbl-crash", name: "Crash" }] },
          relations: { nodes: [] },
          comments: { nodes: [] },
        },
      ],
    ],
  ]);

  const handleLinear = async (request: Request) => {
    const op = DecodeGraphql(await request.text());

    if (op.query.includes("FeedbackMetadata")) {
      return Response.json({
        data: {
          teams: {
            nodes: [
              { id: "team-eng", states: { nodes: [{ id: "state-triage", name: "Triage" }] } },
            ],
          },
          issueLabels: {
            nodes: [...META.labels.entries()].map(([name, id]) => ({ id, name })),
            pageInfo: { hasNextPage: false, endCursor: null },
          },
        },
      });
    }

    if (op.query.includes("CrashSignatureIssues")) {
      const text = JSON.stringify(op.variables);
      const found = [...linearIssuesBySig.entries()].find(([sig]) => text.includes(sig))?.[1] ?? [];

      return Response.json({ data: { issues: { nodes: found } } });
    }

    linearMutations.push(op);

    if (op.query.includes("FileCrashIssue")) {
      return Response.json({
        data: { issueCreate: { success: true, issue: { id: "new-1", identifier: "ENG-12" } } },
      });
    }

    if (op.query.includes("ReopenCrashIssue")) {
      return Response.json({
        data: {
          issueUpdate: { success: true, issue: { id: "closed-1", identifier: "ENG-11" } },
        },
      });
    }

    if (op.query.includes("CommentCrashIssue")) {
      return Response.json({
        data: { commentCreate: { success: true, comment: { id: "cmt-1" } } },
      });
    }

    throw new Error(`Unexpected Linear query: ${op.query}`);
  };

  const fakeFetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const url = new URL(request.url);

      if (url.hostname === "api.axiom.co") return handleAxiom(request);

      if (url.origin === "https://redis.test") return Response.json({ result: 1 });

      if (url.hostname === "api.linear.app" && url.pathname === "/oauth/token") {
        // Short expires_in prevents leaking a warm module-cached token to sibling test files.
        return Response.json({ access_token: "app-token", expires_in: 1 });
      }

      if (url.hostname === "api.linear.app" && url.pathname === "/graphql") {
        return handleLinear(request);
      }

      throw new Error(`Unexpected fetch: ${request.method} ${request.url}`);
    },
    { preconnect: globalThis.fetch.preconnect }
  );

  const original = new Map(Object.keys(env).map((key) => [key, process.env[key]]));
  const realNow = Date.now();

  Object.assign(process.env, env);

  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(async () => new Response(null, { status: 401 }), {
      preconnect: globalThis.fetch.preconnect,
    })
  );

  // Clear any warm S2 module caches, then run with a past clock so our caches expire on restore.
  const nowSpy = spyOn(Date, "now").mockReturnValue(realNow + 600_000);

  try {
    await eng().catch(() => undefined);
    nowSpy.mockReturnValue(realNow - 600_000);
    fetchSpy.mockImplementation(fakeFetch);
    const handler = createCrashCron(env, fakeFetch, () => NOW);

    const response = await handler(
      new Request("https://polaris.lux.dev/api/feedback/crashes", {
        headers: { authorization: `Bearer ${cronSecret}` },
      })
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      day: DAY,
      opened: 1,
      commented: 1,
      reopened: 1,
      skipped: 0,
    });

    // Verify APL queries cover yesterday UTC and never project Host or Account identifiers.
    expect(aplQueries.map((q) => [q.startTime, q.endTime])).toEqual([
      ["2026-12-15T00:00:00.000Z", "2026-12-16T00:00:00.000Z"],
      ["2026-12-15T00:00:00.000Z", "2026-12-16T00:00:00.000Z"],
      ["2026-12-15T00:00:00.000Z", "2026-12-16T00:00:00.000Z"],
    ]);
    expect(dailyCrashCountsApl("telemetry-crashes")).toContain(
      "summarize crashes = sum(crashes), affectedHosts = count() by signature"
    );
    expect(dailyCrashBreakdownApl("telemetry-crashes")).toContain(
      "summarize crashes = sum(crashes), affectedHosts = count() by signature, appVersion, channel, processKind, tag"
    );

    // Verify Linear received open, daily comment, reopen + Regression comment, and zero identity fields.
    const serialized = JSON.stringify(linearMutations);

    expect(linearMutations.map((m) => m.query.match(/mutation (\w+)/)?.[1])).toEqual([
      "FileCrashIssue",
      "CommentCrashIssue",
      "ReopenCrashIssue",
      "CommentCrashIssue",
    ]);
    expect(serialized).not.toContain(SECRET_ID);
    expect(serialized).not.toMatch(/installationId|personId|account|email|reportId/i);
  } finally {
    nowSpy.mockRestore();
    fetchSpy.mockRestore();

    for (const [key, value] of original) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
