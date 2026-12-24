import { expect, spyOn, test } from "bun:test";
import { CrashSignature } from "@polaris/feedback";
import { Schema } from "effect";
import { eng } from "../../_lib/linear";
import {
  CRASH_ROLLING_WINDOW_DAYS,
  crashCountsApl,
  crashWeightsApl,
  rankedCrashWeightsApl,
  rollingCrashDailyBreakdownsApl,
  rollingCrashDailyCountsApl,
  rollingCrashVersionsApl,
} from "./axiom";
import { crashCommentUuid, crashIssueUuid } from "./format";
import { crashCronRoute, createCrashCron, upstashIssueBudget } from "./runtime";

const DAY = "2026-12-15";

const NOW = Date.parse("2026-12-16T02:23:00Z");

const SIG_OPEN = CrashSignature.make("11111111111111111111111111111111");

const SIG_COMMENT = CrashSignature.make("22222222222222222222222222222222");

const SIG_REGRESS = CrashSignature.make("33333333333333333333333333333333");

const SIG_SINGLE_HOST = CrashSignature.make("55555555555555555555555555555555");

const ENG_LABELS = new Map([
  ["Crash", "lbl-crash"],
  ["Daemon", "lbl-daemon"],
  ["Desktop", "lbl-desktop"],
  ["Feedback", "lbl-feedback"],
  ["Regression", "lbl-regression"],
]);

test("the issue budget keeps opens and reopens under separate keys, and writes only on the store's yes", async () => {
  const replies = [
    Response.json({ result: 1 }),
    Response.json({ result: 0 }),
    new Response("down", { status: 503 }),
  ];

  const commands: unknown[] = [];

  const fetcher = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);

      expect(request.headers.get("authorization")).toBe("Bearer token");
      commands.push(await request.json());

      return replies.shift() ?? Response.error();
    },
    { preconnect: globalThis.fetch.preconnect }
  );

  const budget = upstashIssueBudget("https://redis.test", "token", fetcher);

  expect(await budget.consume("opened", DAY, 2)).toBe(true);
  expect(await budget.consume("reopened", DAY, 2)).toBe(false);

  const refused = await budget.consume("opened", DAY, 2).then(
    () => null,
    (error: Error) => error.message
  );

  expect(refused).toBe("Crash issue budget store refused a command");
  expect(commands[0]).toEqual([
    "EVAL",
    expect.any(String),
    1,
    `polaris:feedback:crashes:opened:${DAY}`,
    2,
    172_800,
  ]);
  expect(commands[1]).toContain(`polaris:feedback:crashes:reopened:${DAY}`);
});

test("CRON_SECRET protects the route with constant-time 404 rejection and sanitized 503 errors", async () => {
  let runs = 0;

  const handler = crashCronRoute("top-secret-cron-token", async () => {
    runs += 1;

    return {
      day: DAY,
      windowDays: CRASH_ROLLING_WINDOW_DAYS,
      opened: 0,
      commented: 0,
      reopened: 0,
      skipped: 0,
    };
  });

  const unconfigured = crashCronRoute(undefined, async () => {
    runs += 1;

    return {
      day: DAY,
      windowDays: CRASH_ROLLING_WINDOW_DAYS,
      opened: 0,
      commented: 0,
      reopened: 0,
      skipped: 0,
    };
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
  expect(await ok.json()).toEqual({
    day: DAY,
    windowDays: CRASH_ROLLING_WINDOW_DAYS,
    opened: 0,
    commented: 0,
    reopened: 0,
    skipped: 0,
  });

  const failing = crashCronRoute("top-secret-cron-token", async () => {
    throw new Error("internal-provider-secret-detail");
  });

  const err = await failing(req("Bearer top-secret-cron-token"));

  expect(err.status).toBe(503);
  expect(await err.text()).not.toContain("internal-provider-secret-detail");
});

test("end-to-end cron route queries 8-day rolling window via Axiom dcount, resolves canonicalIssue, paginates comments, never copies stack frames, and drives Linear branches", async () => {
  const SECRET_ID = "deadbeefdeadbeefdeadbeefdeadbeef";
  const cronSecret = "cron-e2e-secret";

  const env = {
    CRON_SECRET: cronSecret,
    TELEMETRY_AXIOM_QUERY_TOKEN: "axiom-query-token",
    TELEMETRY_AXIOM_CRASH_DATASET: "telemetry-crashes",
    TELEMETRY_AXIOM_DATASET: "telemetry-reports",
    KV_REST_API_URL: "https://redis.test",
    KV_REST_API_TOKEN: "redis-token",
    FEEDBACK_LINEAR_CLIENT_ID: "linear-client",
    FEEDBACK_LINEAR_CLIENT_SECRET: "linear-secret",
  };

  const aplQueries: Array<{ apl: string; startTime: string; endTime: string }> = [];
  const redisCommands: Array<Array<unknown>> = [];
  const linearMutations: Array<{ query: string; variables: unknown }> = [];

  // Every reply carries a Host ID and frames nobody asked for, so a leak into Linear would show.
  const tabular = (fields: ReadonlyArray<string>, columns: ReadonlyArray<ReadonlyArray<unknown>>) =>
    Response.json({
      status: { isPartial: false },
      tables: [
        {
          fields: [...fields, "host", "frames"].map((name) => ({ name })),
          columns: [
            ...columns,
            columns[0]?.map(() => SECRET_ID),
            columns[0]?.map(() => "Scrubbed stack"),
          ],
        },
      ],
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

    if (body.apl.includes("make_set(key)")) {
      const rows = [
        `${SIG_OPEN}|stable|0.14.1`,
        `${SIG_COMMENT}|stable|0.14.0`,
        `${SIG_REGRESS}|stable|0.14.1`,
      ].flatMap((key) => [20_700, 20_701, 20_702].map((day) => [key, day, 1]));

      return tabular(
        ["key", "registered", "hosts"],
        [0, 1, 2].map((column) => rows.map((row) => row[column]))
      );
    }

    if (body.apl.includes("processKind")) {
      return tabular(
        [
          "signature",
          "day",
          "appVersion",
          "channel",
          "processKind",
          "tag",
          "crashes",
          "affectedHosts",
        ],
        [
          [SIG_OPEN, SIG_COMMENT, SIG_REGRESS, SIG_SINGLE_HOST],
          [DAY, DAY, DAY, DAY],
          ["0.14.1", "0.14.0", "0.14.1", "0.14.1"],
          ["stable", "stable", "stable", "stable"],
          ["daemon", "client", "daemon", "daemon"],
          ["crash-uncaught", "crash-uncaught", "crash-native-signal", "crash-uncaught"],
          [12, 8, 9, 40],
          [5, 4, 3, 1],
        ]
      );
    }

    if (body.apl.includes("appVersion")) {
      return tabular(
        ["signature", "appVersion", "channel", "crashes", "affectedHosts", "establishedHosts"],
        [
          [SIG_OPEN, SIG_COMMENT, SIG_REGRESS, SIG_SINGLE_HOST],
          ["0.14.1", "0.14.0", "0.14.1", "0.14.1"],
          ["stable", "stable", "stable", "stable"],
          [12, 8, 9, 40],
          [5, 4, 3, 1],
          [5, 4, 3, 1],
        ]
      );
    }

    if (body.apl.includes("by signature, day")) {
      return tabular(
        ["signature", "day", "crashes", "affectedHosts", "firstSeen", "lastSeen"],
        [
          [SIG_OPEN, SIG_COMMENT, SIG_REGRESS, SIG_SINGLE_HOST],
          [DAY, DAY, DAY, DAY],
          [12, 8, 9, 40],
          [5, 4, 3, 1],
          [`${DAY}T01:00:00Z`, `${DAY}T02:00:00Z`, `${DAY}T03:00:00Z`, `${DAY}T04:00:00Z`],
          [`${DAY}T19:00:00Z`, `${DAY}T20:00:00Z`, `${DAY}T21:00:00Z`, `${DAY}T22:00:00Z`],
        ]
      );
    }

    if (body.apl.includes("weight = sum(share)")) {
      const rows = body.apl.includes("| where signature in (")
        ? [
            [SIG_COMMENT, 4],
            [SIG_REGRESS, 3],
          ]
        : [
            [SIG_OPEN, 5],
            [SIG_COMMENT, 4],
            [SIG_REGRESS, 3],
            [SIG_SINGLE_HOST, 1],
          ];

      return tabular(
        ["signature", "weight"],
        [0, 1].map((column) => rows.map((row) => row[column]))
      );
    }

    const totals = ["signature", "crashes", "affectedHosts", "establishedHosts"];
    const seen = ["firstSeen", "lastSeen"];

    const rows = [
      [SIG_OPEN, 12, 5, 5, `${DAY}T01:00:00Z`, `${DAY}T19:00:00Z`],
      [SIG_COMMENT, 8, 4, 4, `${DAY}T02:00:00Z`, `${DAY}T20:00:00Z`],
      [SIG_REGRESS, 9, 3, 3, `${DAY}T03:00:00Z`, `${DAY}T21:00:00Z`],
      [SIG_SINGLE_HOST, 40, 1, 1, `${DAY}T04:00:00Z`, `${DAY}T22:00:00Z`],
    ].filter(([signature]) => body.apl.includes(`"${signature}"`));

    return tabular(
      [...totals, ...seen],
      [0, 1, 2, 3, 4, 5].map((column) => rows.map((row) => row[column]))
    );
  };

  const commentCanonId = crashIssueUuid(SIG_COMMENT);
  const forwardedRootId = "root-eng-18";
  const regressCanonId = crashIssueUuid(SIG_REGRESS);
  const existingDayCommentId = crashCommentUuid(forwardedRootId, DAY);

  const canonicalNodes = new Map([
    [
      SIG_COMMENT,
      {
        id: commentCanonId,
        identifier: "ENG-10",
        description: `Crash Signature: ${SIG_COMMENT}\n\nAnonymous Diagnostics crash counts (no Feedback attached).`,
        completedAt: null,
        canceledAt: null,
        state: { name: "Duplicate", type: "canceled" },
        relations: {
          nodes: [{ type: "duplicate", relatedIssue: { id: forwardedRootId } }],
          pageInfo: { hasNextPage: false, endCursor: null },
        },
      },
    ],
    [
      SIG_REGRESS,
      {
        id: regressCanonId,
        identifier: "ENG-11",
        description: `Crash Signature: ${SIG_REGRESS}\n\nAnonymous Diagnostics crash counts (no Feedback attached).\n\n- Versions: 0.14.0 (stable)`,
        completedAt: "2026-12-12T10:00:00Z",
        canceledAt: null,
        state: { name: "Done", type: "completed" },
        relations: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
      },
    ],
  ]);

  const issueDetailsById = new Map([
    [
      forwardedRootId,
      {
        id: forwardedRootId,
        identifier: "ENG-18",
        description: "Human-filed root issue",
        priority: 3,
        createdAt: "2026-12-10T02:23:00Z",
        completedAt: null,
        canceledAt: null,
        state: { id: "state-triage", name: "Triage", type: "triage" },
        labels: { nodes: [{ id: "lbl-crash", name: "Crash" }] },
        comments: {
          nodes: [
            {
              id: "human-note-1",
              body: "Investigating root cause",
              createdAt: "2026-12-15T15:00:00Z",
            },
          ],
          pageInfo: { hasNextPage: true, endCursor: "cmt-p2" },
        },
      },
    ],
    [
      regressCanonId,
      {
        id: regressCanonId,
        identifier: "ENG-11",
        description: `Crash Signature: ${SIG_REGRESS}\n\nAnonymous Diagnostics crash counts (no Feedback attached).\n\n- Versions: 0.14.0 (stable)`,
        priority: 4,
        createdAt: "2026-12-10T02:23:00Z",
        completedAt: "2026-12-12T10:00:00Z",
        canceledAt: null,
        state: { id: "state-done", name: "Done", type: "completed" },
        labels: { nodes: [{ id: "lbl-crash", name: "Crash" }] },
        comments: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
      },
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
            nodes: [...ENG_LABELS.entries()].map(([name, id]) => ({ id, name })),
            pageInfo: { hasNextPage: false, endCursor: null },
          },
        },
      });
    }

    if (op.query.includes("TrackedCrashSignatures")) {
      const [first, second] = [...canonicalNodes.values()];

      // Feedback can plant the marker line, but not the cron's issue ID (V-446).
      const planted = { ...first, id: "planted", description: `Crash Signature: ${SIG_OPEN}` };

      return Response.json({
        data: {
          issues: op.variables.after
            ? { nodes: [second], pageInfo: { hasNextPage: false, endCursor: null } }
            : { nodes: [planted, first], pageInfo: { hasNextPage: true, endCursor: "tracked-p2" } },
        },
      });
    }

    if (op.query.includes("FeedbackCrash")) {
      const filter = JSON.stringify(op.variables.filter);

      if (filter.includes(forwardedRootId)) {
        return Response.json({
          data: {
            issues: {
              nodes: [
                {
                  id: forwardedRootId,
                  identifier: "ENG-18",
                  description: "Human-filed root issue",
                  completedAt: null,
                  canceledAt: null,
                  state: { name: "Triage", type: "triage" },
                  relations: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
                },
              ],
              pageInfo: { hasNextPage: false, endCursor: null },
            },
          },
        });
      }

      const found = [...canonicalNodes.entries()].find(([sig]) => filter.includes(sig))?.[1];

      return Response.json({
        data: {
          issues: {
            nodes: found ? [found] : [],
            pageInfo: { hasNextPage: false, endCursor: null },
          },
        },
      });
    }

    if (op.query.includes("CrashIssueDetails")) {
      const id = String(op.variables.id);

      return Response.json({ data: { issue: issueDetailsById.get(id) ?? null } });
    }

    if (op.query.includes("CrashIssueComments")) {
      expect(op.variables).toEqual({ id: forwardedRootId, after: "cmt-p2" });

      return Response.json({
        data: {
          issue: {
            comments: {
              nodes: [
                {
                  id: existingDayCommentId,
                  body: `Daily crash counts · ${DAY}\n\n- Affected Hosts: 3\n- Crashes: 5\n- First seen: ${DAY}T02:00:00Z\n- Last seen: ${DAY}T12:00:00Z\n- Versions: 0.14.0 (stable)`,
                  createdAt: "2026-12-15T14:00:00Z",
                },
              ],
              pageInfo: { hasNextPage: false, endCursor: null },
            },
          },
        },
      });
    }

    linearMutations.push(op);

    if (op.query.includes("FileCrashIssue")) {
      return Response.json({
        data: {
          issueCreate: {
            success: true,
            issue: { id: crashIssueUuid(SIG_OPEN), identifier: "ENG-12" },
          },
        },
      });
    }

    if (op.query.includes("ReopenCrashIssue")) {
      return Response.json({
        data: {
          issueUpdate: { success: true, issue: { id: regressCanonId, identifier: "ENG-11" } },
        },
      });
    }

    if (op.query.includes("CommentCrashIssue")) {
      return Response.json({
        data: { commentCreate: { success: true, comment: { id: "cmt-1" } } },
      });
    }

    if (op.query.includes("UpdateCrashComment")) {
      return Response.json({
        data: { commentUpdate: { success: true, comment: { id: existingDayCommentId } } },
      });
    }

    throw new Error(`Unexpected Linear query: ${op.query}`);
  };

  const decodeRedisCmd = Schema.decodeUnknownSync(
    Schema.fromJsonString(Schema.Array(Schema.Unknown))
  );

  const fakeFetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const url = new URL(request.url);

      if (url.hostname === "api.axiom.co") return handleAxiom(request);

      if (url.origin === "https://redis.test") {
        redisCommands.push([...decodeRedisCmd(await request.text())]);

        return Response.json({ result: 1 });
      }

      if (url.hostname === "api.linear.app" && url.pathname === "/oauth/token") {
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
      windowDays: CRASH_ROLLING_WINDOW_DAYS,
      opened: 1,
      commented: 1,
      reopened: 1,
      skipped: 1,
    });

    // Verify APL queries span the full 8-day rolling window, use dcount(host), and never touch frames.
    expect(aplQueries).toHaveLength(7);
    // Host-gating queries read 30 days of Reports; crash rows stay inside the 8-day window.
    expect(aplQueries.map((q) => [q.startTime, q.endTime])).toEqual([
      ["2026-11-16T00:00:00.000Z", "2026-12-16T00:00:00.000Z"],
      ["2026-11-16T00:00:00.000Z", "2026-12-16T00:00:00.000Z"],
      ["2026-11-16T00:00:00.000Z", "2026-12-16T00:00:00.000Z"],
      ["2026-11-16T00:00:00.000Z", "2026-12-16T00:00:00.000Z"],
      ["2026-12-08T00:00:00.000Z", "2026-12-16T00:00:00.000Z"],
      ["2026-11-16T00:00:00.000Z", "2026-12-16T00:00:00.000Z"],
      ["2026-12-08T00:00:00.000Z", "2026-12-16T00:00:00.000Z"],
    ]);

    for (const { apl } of aplQueries) {
      expect(apl).toContain("_time >= datetime(2026-12-08T00:00:00.000Z)");
    }

    for (const { apl } of aplQueries.slice(0, 4)) expect(apl).toContain('["telemetry-reports"]');

    for (const { apl } of aplQueries.slice(2, 4)) {
      expect(apl).toContain("| extend established = host in (Established)");
    }

    for (const { apl } of aplQueries) expect(apl).not.toContain("join");

    const window = {
      startTime: "2026-12-08T00:00:00.000Z",
      endTime: "2026-12-16T00:00:00.000Z",
      endDay: DAY,
    };

    for (const query of [
      crashCountsApl("telemetry-crashes", "telemetry-reports", window, [SIG_COMMENT]),
      rollingCrashVersionsApl("telemetry-crashes", "telemetry-reports", window, [SIG_OPEN]),
      rollingCrashDailyCountsApl("telemetry-crashes", window, [SIG_OPEN]),
      rollingCrashDailyBreakdownsApl("telemetry-crashes", window, [SIG_OPEN]),
    ]) {
      expect(query).toContain("affectedHosts = dcount(host)");
      expect(query).not.toContain("frames");
    }

    const axiom = ["telemetry-crashes", "telemetry-reports", window] as const;
    const weights = crashWeightsApl(...axiom, [SIG_COMMENT]);

    // A Host's share divides by everything it reported, so the filter comes after the split.
    expect(weights.indexOf("reported = dcountif")).toBeLessThan(
      weights.indexOf("| where signature in (")
    );

    const floor = { minHostsToOpen: 3, minRegistrationDays: 3 };

    expect(`${weights}${rankedCrashWeightsApl(...axiom, floor, 200)}`).not.toContain("frames");

    expect(redisCommands.some((cmd) => cmd[0] === "EVAL")).toBe(true);

    const serialized = JSON.stringify(linearMutations);

    expect(linearMutations.map((m) => m.query.match(/mutation (\w+)/)?.[1])).toEqual([
      "FileCrashIssue",
      "CommentCrashIssue",
      "UpdateCrashComment",
      "ReopenCrashIssue",
      "CommentCrashIssue",
    ]);
    expect(serialized).not.toContain(SECRET_ID);
    expect(serialized).not.toContain(SIG_SINGLE_HOST);
    expect(serialized).not.toMatch(
      /installationId|personId|account|email|reportId|Scrubbed stack/i
    );
  } finally {
    nowSpy.mockRestore();
    fetchSpy.mockRestore();

    for (const [key, value] of original) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
