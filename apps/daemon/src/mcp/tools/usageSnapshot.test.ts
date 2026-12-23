import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { PlanEvidence, PlanLimit } from "@polaris/protocol";
import { Deferred, Effect, Layer, Schema, Stream } from "effect";
import { claudeConstellationOptions } from "../../harness/claude/constellation.ts";
import { fromSnapshot } from "../../harness/limits/codex.ts";
import { attachConstellation } from "../../harness/constellation/attachment.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { PlanLimitSink } from "../../services.ts";
import { emptyQuota, type QuotaSnapshot, UsageIndex } from "../../usage/service.ts";
import { codexBarSnapshots } from "../../usage/sources/decode.ts";
import { sourceSessions } from "../../usage/sources/testing.ts";
import { UsageIndexLive } from "../../usage/UsageIndex.ts";
import { McpBinding } from "../binding.ts";
import { mcpHttp } from "../http.ts";
import { REMOTE_TOOLS } from "../remote/index.ts";
import { fakeCommands, leadBinding, workerBinding } from "../testing.ts";
import { McpTokens } from "../tokens.ts";
import { plainBinding } from "./data.testing.ts";

const NAME = "usage_snapshot";

const read = (client: Client) => client.callTool({ name: NAME, arguments: {} });

const connect = Effect.fnUntraced(function* (origin: string, binding: McpBinding, preload = false) {
  const token = yield* (yield* McpTokens).issue(binding);
  const url = new URL(`/mcp/${token}`, origin);

  if (preload) url.searchParams.set("preload", "lead");

  return yield* Effect.acquireRelease(
    Effect.promise(async () => {
      const client = new Client({ name: "usage-snapshot-test", version: "1" });
      // SAFETY: the SDK transport's optional sessionId differs only under exactOptionalPropertyTypes.
      await client.connect(new StreamableHTTPClientTransport(url) as Transport);

      return client;
    }),
    (client) => Effect.promise(() => client.close())
  );
});

const withMcp = <A, E, R>(
  provideUsage: (root: string) => Layer.Layer<UsageIndex>,
  run: (
    origin: string,
    root: string,
    commands: ReturnType<typeof fakeCommands>["commands"]
  ) => Effect.Effect<A, E, R>,
  seed?: (root: string) => Effect.Effect<void>
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const root = yield* Effect.acquireRelease(
        Effect.sync(() => newTempDir("pl-m-usage-", { short: true })),
        (dir) => Effect.sync(() => removeTempDir(dir))
      );

      if (seed !== undefined) yield* seed(root);

      return yield* Effect.gen(function* () {
        const { commands } = fakeCommands();
        const { origin } = yield* mcpHttp(commands);

        return yield* run(origin, root, commands);
      }).pipe(
        Effect.provide(Layer.merge(McpTokens.layer(join(root, "mcp.sqlite")), provideUsage(root)))
      );
    })
  );

const testUsage = (snapshot: () => QuotaSnapshot) => {
  const unexpected = Effect.die("Usage snapshot must not use refresh, query, watch or planLimits");

  return Layer.succeed(UsageIndex, {
    cachedQuota: Effect.sync(snapshot),
    refresh: () => unexpected,
    query: () => unexpected,
    responses: () => unexpected,
    changes: () => Stream.fromEffect(unexpected),
    planLimits: unexpected,
  });
};

const earlier = "2026-12-05T12:00:00.000Z";

const latest = "2026-12-06T12:00:00.000Z";

const reset = "2026-12-07T12:00:00.000Z";

const ultraAccount = "a".repeat(64);

const maxAccount = "b".repeat(64);

const limit = (props: Partial<PlanLimit>) =>
  PlanLimit.make({
    provider: "claude",
    harness: "claude",
    account: ultraAccount,
    source: "codexbar",
    kind: "weekly",
    scope: null,
    windowMinutes: 10_080,
    usedPercent: 25,
    status: "ok",
    resetsAt: reset,
    observedAt: earlier,
    plan: "max",
    ...props,
  });

const callWithSnapshot = (snapshot: QuotaSnapshot) =>
  Effect.runPromise(
    withMcp(
      () => testUsage(() => snapshot),
      (origin) =>
        Effect.flatMap(connect(origin, leadBinding), (client) => Effect.promise(() => read(client)))
    )
  );

test("reads cached windows by account and hides the older Max five-hour window when Claude Ultra evidence is newer", async () => {
  const weekly = limit({});
  const fiveHour = limit({ kind: "five-hour", windowMinutes: 300, usedPercent: 72 });

  const result = await callWithSnapshot({
    plans: [
      PlanEvidence.make({
        provider: "claude",
        account: ultraAccount,
        plan: "Ultra",
        observedAt: latest,
      }),
    ],
    limits: [
      fiveHour,
      weekly,
      limit({ scope: "Fable", usedPercent: 88, plan: null, observedAt: latest }),
      limit({ ...fiveHour, account: maxAccount }),
      limit({ provider: "codex", harness: "codex", account: null, plan: "pro", usedPercent: 0 }),
      limit({
        provider: "antigravity",
        harness: "antigravity",
        account: null,
        scope: "Gemini",
        plan: null,
        usedPercent: null,
        resetsAt: null,
      }),
    ],
  });

  expect(result.isError).not.toBe(true);
  expect(result.structuredContent).toMatchObject({
    accounts: [
      {
        provider: "claude",
        account: ultraAccount,
        plan: "ultra",
        fetchedAt: latest,
        windows: [
          {
            kind: "weekly",
            scope: null,
            windowMinutes: 10_080,
            usedPercent: 25,
            resetsAt: reset,
            fetchedAt: earlier,
          },
          {
            kind: "weekly",
            scope: "Fable",
            windowMinutes: 10_080,
            usedPercent: 88,
            resetsAt: reset,
            fetchedAt: latest,
          },
        ],
      },
      {
        provider: "claude",
        account: maxAccount,
        plan: "max",
        fetchedAt: earlier,
        windows: [{ kind: "five-hour", usedPercent: 72 }],
      },
      {
        provider: "codex",
        account: null,
        plan: "pro",
        fetchedAt: earlier,
        windows: [{ kind: "weekly", usedPercent: 0 }],
      },
      {
        provider: "antigravity",
        account: null,
        plan: null,
        fetchedAt: earlier,
        windows: [{ kind: "weekly", scope: "Gemini", usedPercent: null, resetsAt: null }],
      },
    ],
  });
  expect(JSON.stringify(result.content)).toContain(
    `weekly / Fable (10080 min): 88% used; resetsAt ${reset}; fetchedAt ${latest}`
  );
});

test.each(["Ultra", "ultra", "Claude Max 20x"])(
  "CodexBar Claude %s decodes and reports only the weekly windows through MCP",
  async (loginMethod) => {
    const measurement = (windowMinutes: number, usedPercent: number) => ({
      windowMinutes,
      usedPercent,
      resetsAt: reset,
    });

    const payload = [
      {
        provider: "claude",
        usage: {
          loginMethod,
          accountEmail: "cw@example.test",
          primary: measurement(300, 10),
          secondary: measurement(10_080, 45),
          extraRateWindows: [
            {
              id: "claude-weekly-scoped-fable",
              title: "Fable only",
              window: measurement(10_080, 70),
            },
          ],
        },
      },
    ];

    const reading = codexBarSnapshots(JSON.stringify(payload), latest)?.accounts[0];

    if (reading === undefined) throw new Error("Missing CodexBar reading");
    const result = await callWithSnapshot({ limits: reading.limits, plans: [] });
    expect(result.structuredContent).toMatchObject({
      accounts: [
        {
          provider: "claude",
          account: reading.account,
          plan: "ultra",
          fetchedAt: latest,
          windows: [
            { kind: "weekly", scope: null, usedPercent: 45, resetsAt: reset },
            { kind: "weekly", scope: "Fable", usedPercent: 70, resetsAt: reset },
          ],
        },
      ],
    });
    expect(reading.noFiveHour).toMatchObject({ provider: "claude", observedAt: latest });
  }
);

test("a reopened legacy CodexBar cache hides only Ultra's unscoped primary with no duration", async () => {
  let sourceRuns = 0;

  const index = (root: string) =>
    UsageIndexLive({
      dbPath: join(root, "usage.sqlite"),
      env: { HOME: root, CODEX_HOME: root },
      refreshLimitSources: Effect.sync(() => {
        sourceRuns++;
      }),
    }).pipe(Layer.provide(sourceSessions));

  // Matches the rows written by the old CodexBar decoder when primary had no duration.
  const legacyRows = (account: string, plan: string) => [
    limit({ account, plan, kind: "primary", windowMinutes: null, usedPercent: 31 }),
    limit({ account, plan, usedPercent: 21 }),
    limit({ account, plan, scope: "Fable", usedPercent: 54 }),
  ];

  const seed = (root: string) =>
    Effect.gen(function* () {
      const sink = yield* PlanLimitSink;
      yield* Effect.forEach(
        [...legacyRows(ultraAccount, "Ultra"), ...legacyRows(maxAccount, "Claude Max 5x")],
        sink.report,
        { discard: true }
      );
    }).pipe(Effect.provide(index(root)));

  const result = await Effect.runPromise(
    withMcp(
      index,
      (origin) =>
        Effect.flatMap(connect(origin, leadBinding), (client) =>
          Effect.promise(() => read(client))
        ),
      seed
    )
  );

  const readings = Schema.decodeUnknownSync(
    Schema.Struct({
      accounts: Schema.Array(
        Schema.Struct({
          account: Schema.String,
          plan: Schema.String,
          windows: Schema.Array(
            Schema.Struct({
              kind: Schema.String,
              scope: Schema.NullOr(Schema.String),
              windowMinutes: Schema.NullOr(Schema.Number),
              usedPercent: Schema.Number,
            })
          ),
        })
      ),
    })
  )(result.structuredContent);

  const forAccount = (id: string) => {
    const reading = readings.accounts.find(({ account }) => account === id);

    return reading === undefined
      ? undefined
      : {
          plan: reading.plan,
          windows: reading.windows.toSorted((a, b) => a.usedPercent - b.usedPercent),
        };
  };

  expect(forAccount(ultraAccount)).toEqual({
    plan: "ultra",
    windows: [
      { kind: "weekly", scope: null, windowMinutes: 10_080, usedPercent: 21 },
      { kind: "weekly", scope: "Fable", windowMinutes: 10_080, usedPercent: 54 },
    ],
  });
  expect(forAccount(maxAccount)).toEqual({
    plan: "Claude Max 5x",
    windows: [
      { kind: "weekly", scope: null, windowMinutes: 10_080, usedPercent: 21 },
      { kind: "primary", scope: null, windowMinutes: null, usedPercent: 31 },
      { kind: "weekly", scope: "Fable", windowMinutes: 10_080, usedPercent: 54 },
    ],
  });
  expect(sourceRuns).toBe(0);
});

test("credential-shaped values in native labels never become routing data", async () => {
  const plan = "sk-ant-fixture-owned-plan";
  const scope = "eyJhbGciOiJIUzI1NiJ9.fixture-signature.fixture";
  const kind = "ghp_fixturewindowlabel";
  const account = "native.user@example.test";
  const provider = "ghp_fixturesyntheticprovider";
  const invalidTime = "raw_cli_timestamp_fixture";

  const result = await callWithSnapshot({
    limits: [
      limit({
        source: "harness",
        account,
        plan,
        scope,
        kind,
        observedAt: invalidTime,
        resetsAt: invalidTime,
      }),
      limit({ source: "harness", provider }),
    ],
    plans: [],
  });

  const wire = JSON.stringify(result);

  for (const value of [plan, scope, kind, account, provider, invalidTime])
    expect(wire).not.toContain(value);
  expect(result.structuredContent).toMatchObject({
    accounts: [
      {
        provider: "claude",
        account: null,
        plan: null,
        fetchedAt: null,
        windows: [
          {
            kind: "weekly",
            scope: "unrecognized model",
            usedPercent: 25,
            fetchedAt: null,
            resetsAt: null,
          },
        ],
      },
    ],
  });
});

test("public native plan and model names still identify a scoped Codex window", async () => {
  const result = await callWithSnapshot({
    limits: fromSnapshot(
      {
        limitId: "spark",
        limitName: "GPT-5.3 Spark",
        planType: "prolite",
        primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: Date.parse(reset) / 1000 },
      },
      latest
    ),
    plans: [],
  });

  expect(result.structuredContent).toMatchObject({
    accounts: [
      {
        provider: "codex",
        account: null,
        plan: "prolite",
        windows: [{ kind: "five-hour", scope: "GPT-5.3 Spark", usedPercent: 12, resetsAt: reset }],
      },
    ],
  });
});

test("a forbidden argument gets an actionable empty-input fix without echoing its value", async () => {
  await Effect.runPromise(
    withMcp(
      () =>
        testUsage(() => {
          throw new Error("Invalid input cannot read the cache");
        }),
      (origin) =>
        Effect.gen(function* () {
          const client = yield* connect(origin, leadBinding);

          const result = yield* Effect.promise(() =>
            client.callTool({
              name: NAME,
              arguments: { verbose: true, token: "fake-invalid-input-token" },
            })
          );

          expect(result.isError).toBe(true);
          expect(result.content).toEqual([
            {
              type: "text",
              text: "E-INPUT: usage_snapshot takes no input fields.\nFix: Remove all fields and call usage_snapshot with {}.",
            },
          ]);
        })
    )
  );
});

test("neither MCP text nor structured output carries credentials, identity or raw CLI fields", async () => {
  const polluted = {
    ...limit({}),
    raw: { stdout: "fake-cli-stdout", stderr: "fake-cli-stderr" },
    accessToken: "fake-access-token",
    cookies: "fake-browser-cookie",
    accountEmail: "customer@example.test",
  };

  const snapshot = {
    limits: [polluted],
    plans: [
      {
        provider: "claude",
        account: ultraAccount,
        plan: "ultra",
        observedAt: latest,
        authorization: "fake-plan-authorization",
      },
    ],
    credentials: "fake-credentials",
  };

  const result = await callWithSnapshot(snapshot);
  expect(result.isError).not.toBe(true);
  const wire = JSON.stringify(result);

  for (const secret of [
    "fake-cli-stdout",
    "fake-cli-stderr",
    "fake-access-token",
    "fake-browser-cookie",
    "customer@example.test",
    "fake-plan-authorization",
    "fake-credentials",
  ])
    expect(wire).not.toContain(secret);
  expect(result.structuredContent).toMatchObject({
    accounts: [{ account: ultraAccount, plan: "ultra", windows: [{ usedPercent: 25 }] }],
  });
});

test("an empty cache answers without opening the Usage database or queuing a source run", async () => {
  let sourceRuns = 0;
  const activeRequests: Array<string> = [];
  const started = Deferred.makeUnsafe<void>();

  const queueSource = Effect.sync(() => {
    sourceRuns++;
    Deferred.doneUnsafe(started, Effect.void);
  });

  await Effect.runPromise(
    withMcp(
      (root) =>
        Layer.effect(
          UsageIndex,
          Effect.map(UsageIndex, (usage) => ({
            ...usage,
            changes: (userAccess) => {
              activeRequests.push("watch");

              return usage.changes(userAccess);
            },
            refresh: (harnesses) => {
              activeRequests.push("refresh");

              return usage.refresh(harnesses);
            },
            query: (input, userAccess) => {
              activeRequests.push("query");

              return usage.query(input, userAccess);
            },
          }))
        ).pipe(
          Layer.provide(
            UsageIndexLive({
              dbPath: join(root, "usage.sqlite"),
              env: { HOME: root, CODEX_HOME: root },
              refreshLimitSources: queueSource,
            }).pipe(Layer.provide(sourceSessions))
          )
        ),
      (origin, root) =>
        Effect.gen(function* () {
          const client = yield* connect(origin, workerBinding);
          const result = yield* Effect.promise(() => read(client));
          expect(result.isError).not.toBe(true);
          expect(result.content).toEqual([
            {
              type: "text",
              text: "No cached Plan Limit snapshot on this Host yet. No sources were run.",
            },
          ]);
          expect(result.structuredContent).toEqual({ accounts: [] });
          expect(existsSync(join(root, "usage.sqlite"))).toBe(false);
          expect(activeRequests).toEqual([]);
          expect(sourceRuns).toBe(0);

          const usage = yield* UsageIndex;
          yield* Effect.forkScoped(Stream.runDrain(usage.changes(() => true)));
          yield* Deferred.await(started);
          expect(activeRequests).toEqual(["watch"]);
          expect(sourceRuns).toBe(1);
        })
    )
  );
});

test("only local Leads and workers can call it, including a Codex Plain preload after it becomes Lead", async () => {
  await Effect.runPromise(
    withMcp(
      () => testUsage(() => emptyQuota),
      (origin) =>
        Effect.gen(function* () {
          const plain = yield* connect(origin, plainBinding);
          const preloaded = yield* connect(origin, plainBinding, true);
          const lead = yield* connect(origin, leadBinding);
          const worker = yield* connect(origin, workerBinding);

          const navigator = yield* connect(
            origin,
            McpBinding.cases.Navigator.make({
              sessionId: plainBinding.sessionId,
              constellationId: plainBinding.constellationId,
              workspaceId: plainBinding.workspaceId,
            })
          );

          const inspector = yield* connect(
            origin,
            McpBinding.cases.Inspector.make({
              sessionId: workerBinding.sessionId,
              constellationId: workerBinding.constellationId,
              attemptId: workerBinding.attemptId,
              inspectionId: "inspect-test",
            })
          );

          yield* Effect.promise(async () => {
            for (const client of [plain, navigator, inspector]) {
              expect((await client.listTools()).tools.map(({ name }) => name)).not.toContain(NAME);
              expect((await read(client)).isError).toBe(true);
            }

            for (const client of [preloaded, lead, worker]) {
              const tool = (await client.listTools()).tools.find(({ name }) => name === NAME);
              expect(tool?.annotations).toEqual({ readOnlyHint: true, openWorldHint: false });
            }

            const refused = await read(preloaded);
            expect(refused.isError).toBe(true);
            expect(JSON.stringify(refused.content)).toContain("E-START-FIRST");
            expect((await read(lead)).isError).not.toBe(true);
            expect((await read(worker)).isError).not.toBe(true);
            const extra = await worker.callTool({ name: NAME, arguments: { account: "forged" } });
            expect(extra.isError).toBe(true);
          });
          yield* (yield* McpTokens).advanceLeads(
            plainBinding.sessionId,
            plainBinding.constellationId
          );
          const advanced = yield* Effect.promise(() => read(preloaded));
          expect(advanced.isError).not.toBe(true);
        })
    )
  );
  expect(REMOTE_TOOLS).not.toContain(NAME);
});

test("the in-process Claude catalog returns new cache readings without reattaching", async () => {
  let snapshot = emptyQuota;

  await Effect.runPromise(
    withMcp(
      () => testUsage(() => snapshot),
      (origin, _root, commands) =>
        Effect.gen(function* () {
          const attachment = yield* attachConstellation(workerBinding, origin, commands);
          const server = claudeConstellationOptions([attachment]).mcpServers?.polaris;

          if (server?.type !== "sdk") throw new Error("Missing Claude MCP server");

          yield* Effect.promise(async () => {
            const [local, remote] = InMemoryTransport.createLinkedPair();
            const client = new Client({ name: "usage-snapshot-claude-test", version: "1" });

            try {
              await server.instance.connect(remote);
              await client.connect(local);
              expect((await client.listTools()).tools.map(({ name }) => name)).toContain(NAME);
              expect((await read(client)).structuredContent).toEqual({ accounts: [] });
              snapshot = { limits: [limit({ usedPercent: 48 })], plans: [] };
              expect((await read(client)).structuredContent).toMatchObject({
                accounts: [{ provider: "claude", windows: [{ usedPercent: 48 }] }],
              });
            } finally {
              await client.close();
            }
          });
        })
    )
  );
});
