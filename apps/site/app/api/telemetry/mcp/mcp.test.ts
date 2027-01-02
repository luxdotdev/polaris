import { afterEach, beforeAll, expect, setSystemTime, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { Schema } from "effect";
import { createLocalJWKSet, errors, exportJWK, generateKeyPair, SignJWT } from "jose";
import { adminStore } from "../../../../lib/telemetry/adminStore";
import {
  fixtureReports,
  fixtureSources,
  type Sources,
} from "../../../(internal)/telemetry/_lib/sources";
import {
  adoptionView,
  budgetsView,
  crashesView,
  funnelView,
  latencyView,
  regressionsView,
  shareView,
} from "../../../(internal)/telemetry/_lib/views";
import { protectedResource } from "./_lib/access";
import { telemetryMcp, type HandlerDeps } from "./_lib/handler";
import { render } from "./_lib/report";

const ISSUER = "https://accounts.example.test";

const RESOURCE = "http://localhost:3000/api/telemetry/mcp";

const env = {
  NODE_ENV: "test",
  TELEMETRY_ACCOUNT_ISSUER: ISSUER,
  TELEMETRY_ADMIN_PERSON_IDS: "p_admin",
  // Skips the dashboards' sign-in in development, and must not skip this one.
  TELEMETRY_DEV_ADMIN: "1",
};

const { privateKey, publicKey } = await generateKeyPair("EdDSA");

const stranger = await generateKeyPair("EdDSA");

const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), alg: "EdDSA" }] });

let sources: Sources;

beforeAll(() => {
  sources = fixtureSources(fixtureReports());
});

afterEach(() => {
  setSystemTime();
});

interface TokenOptions {
  readonly sub?: string;
  readonly aud?: string;
  readonly scope?: string;
  readonly iss?: string;
  readonly typ?: string;
  readonly expires?: string;
  readonly key?: CryptoKey;
}

const tokenFor = (options: TokenOptions = {}) =>
  new SignJWT({
    scope: options.scope ?? "telemetry offline_access",
    azp: "https://agent.example/c",
  })
    .setProtectedHeader({ alg: "EdDSA", typ: options.typ ?? "at+jwt" })
    .setIssuer(options.iss ?? ISSUER)
    .setAudience(options.aud ?? RESOURCE)
    .setSubject(options.sub ?? "p_admin")
    .setIssuedAt()
    .setExpirationTime(options.expires ?? "15m")
    .sign(options.key ?? privateKey);

const deps = (overrides: Partial<HandlerDeps> = {}): HandlerDeps => ({
  env,
  store: adminStore(env),
  sources: () => sources,
  now: Date.now,
  keys,
  ...overrides,
});

const call = (
  token: string | null,
  overrides: Partial<HandlerDeps> = {},
  init: RequestInit = {}
) => {
  const headers = new Headers({
    accept: "application/json, text/event-stream",
    "content-type": "application/json",
  });

  if (token !== null) headers.set("authorization", `Bearer ${token}`);

  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  const request = new Request(RESOURCE, { method: "POST", headers, body, ...init });

  return telemetryMcp(request, deps(overrides), {});
};

const connect = async (overrides: Partial<HandlerDeps> = {}) => {
  const token = await tokenFor();
  const client = new Client({ name: "telemetry-test", version: "1" });

  const transport = new StreamableHTTPClientTransport(new URL(RESOURCE), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
    fetch: (url, init) => telemetryMcp(new Request(url, init), deps(overrides), {}),
  });

  // SAFETY: SDK 1.30.1's concrete transport declares sessionId as string | undefined; its own interface makes it optional.
  await client.connect(transport as Transport);

  return client;
};

const Answer = Schema.Struct({
  isError: Schema.optional(Schema.Boolean),
  content: Schema.Tuple([Schema.Struct({ text: Schema.String })]),
  structuredContent: Schema.Struct({
    sections: Schema.optional(
      Schema.Array(
        Schema.Struct({
          title: Schema.String,
          rows: Schema.Array(Schema.Record(Schema.String, Schema.Json)),
        })
      )
    ),
  }),
});

const ask = async (
  name: string,
  args: Record<string, string | number>,
  overrides: Partial<HandlerDeps> = {}
) => {
  const client = await connect(overrides);

  try {
    const answer = Schema.decodeUnknownSync(Answer)(
      await client.callTool({ name, arguments: args })
    );

    return {
      failed: answer.isError === true,
      text: answer.content[0].text,
      sections: answer.structuredContent.sections ?? [],
    };
  } finally {
    await client.close();
  }
};

const query = (args: Record<string, string | number>) => ask("telemetry_query", args);

test("the catalog is the two read-only tools", async () => {
  const client = await connect();
  const { tools } = await client.listTools();
  await client.close();

  expect(tools.map((tool) => tool.name)).toEqual(["telemetry_overview", "telemetry_query"]);
  expect(tools.every((tool) => tool.annotations?.readOnlyHint === true)).toBe(true);
  expect(tools[1]?.inputSchema.required).toEqual(["view"]);
});

test.each([
  ["no token", () => Promise.resolve(null), 401, null],
  [
    "the Gateway's audience",
    () => tokenFor({ aud: "https://mcp.polaris.lux.dev/mcp" }),
    401,
    "invalid_token",
  ],
  ["another issuer", () => tokenFor({ iss: "https://evil.example" }), 401, "invalid_token"],
  ["another key", () => tokenFor({ key: stranger.privateKey }), 401, "invalid_token"],
  ["an expired token", () => tokenFor({ expires: "-5m" }), 401, "invalid_token"],
  [
    "a registration token",
    () => tokenFor({ typ: "polaris-registration+jwt" }),
    401,
    "invalid_token",
  ],
  ["the agent scope", () => tokenFor({ scope: "agent offline_access" }), 403, "insufficient_scope"],
])("%s is refused with a challenge that leads to sign-in", async (_name, token, status, error) => {
  const response = await call(await token());
  const challenge = response.headers.get("www-authenticate") ?? "";

  expect(response.status).toBe(status);
  expect(challenge).toContain('scope="telemetry offline_access"');
  expect(challenge).toContain(
    'resource_metadata="http://localhost:3000/.well-known/oauth-protected-resource/api/telemetry/mcp"'
  );
  expect(/error="([^"]+)"/.exec(challenge)?.[1] ?? null).toBe(error);
});

test("a valid token for someone off the allowlist is refused without a challenge", async () => {
  const response = await call(await tokenFor({ sub: "p_visitor" }));

  expect(response.status).toBe(403);
  expect(response.headers.get("www-authenticate")).toBeNull();
});

test("while the dashboards are off, the endpoint and its metadata are a 404", async () => {
  const off = { ...env, TELEMETRY_ADMIN_PERSON_IDS: "" };

  expect((await call(await tokenFor(), { env: off })).status).toBe(404);
  expect(protectedResource(off).status).toBe(404);
  expect(await protectedResource(env).json()).toMatchObject({
    resource: RESOURCE,
    authorization_servers: [ISSUER],
    scopes_supported: ["telemetry"],
  });
});

test("when the Account Server's keys can't be fetched, the answer is to retry, not to sign in", async () => {
  const response = await call(await tokenFor(), {
    keys: () => Promise.reject(new errors.JWKSTimeout()),
  });

  expect(response.status).toBe(503);
  expect(response.headers.get("retry-after")).toBe("60");
});

test("only a small POST is read, and nothing is cacheable", async () => {
  const token = await tokenFor();

  const get = await call(token, {}, { method: "GET", body: null });
  expect(get.status).toBe(405);
  expect((await call(token, {}, { body: "x".repeat(65 * 1024) })).status).toBe(413);
  expect((await call(token)).headers.get("cache-control")).toBe("private, no-store");
});

const LIVE = { rangeDays: 30, origin: "live" } as const;

test("latency answers with the page's numbers, for the filters and breakdown asked for", async () => {
  const filter = { rangeDays: 7, origin: "live", channel: "nightly" } as const;
  const page = await latencyView(sources, filter, "harness");
  const { sections } = await query({ view: "latency", by: "harness", days: 7, channel: "nightly" });

  expect(page.length).toBeGreaterThan(0);
  expect(sections[0]?.rows.map((row) => [row.turns, row.ttftP95Ms, row.turnP50Ms])).toEqual(
    page.map((row) => [row.turns, row.ttftMs.p95, row.turnDurationMs.p50])
  );
});

test("budgets answers with the page's totals, then its days", async () => {
  const page = await budgetsView(sources, LIVE);
  const { sections } = await query({ view: "budgets", by: "day" });

  expect(sections[0]?.rows.map((row) => [row.day, row.memoryMbP95])).toEqual([
    ["All", page.total.p95.memoryMb],
    ...page.byDay.map((row) => [row.bucket, row.p95.memoryMb]),
  ]);
});

test("tokens answers with the page's shares, by Model and by day", async () => {
  const page = await shareView(sources, LIVE, "turns", "interactive");
  const args = { view: "tokens", measure: "turns", sessionStart: "interactive" };
  const byModel = await query(args);
  const byDay = await query({ ...args, by: "day" });
  const [top] = page.series;

  expect(byModel.sections[0]?.rows.map((row) => [row.model, row.total])).toEqual(
    page.series.map((row) => [row.model, row.total])
  );
  expect(byDay.sections[0]?.rows.map((row) => row[top?.model ?? ""])).toEqual([
    ...(top?.values ?? []),
  ]);
});

test("adoption and onboarding answer with the pages' numbers", async () => {
  const [features, steps] = await Promise.all([
    adoptionView(sources, LIVE),
    funnelView(sources, LIVE),
  ]);

  const adoption = await query({ view: "adoption" });
  const onboarding = await query({ view: "onboarding" });

  expect(adoption.sections[0]?.rows.map((row) => [row.feature, row.installations])).toEqual(
    features.rows.map((row) => [row.feature, row.activeHosts])
  );
  expect(onboarding.sections[0]?.rows.map((row) => row.installations)).toEqual(
    steps.map((step) => step.hosts)
  );
});

test("onboarding reports steps reached without a reported install, instead of saying there are none", async () => {
  const late: Sources = {
    ...sources,
    query: {
      ...sources.query,
      onboardingFunnel: async () => [{ milestone: "first-session", hosts: 2 }],
    },
  };

  const answer = await ask("telemetry_query", { view: "onboarding" }, { sources: () => late });

  expect(answer.text).toStartWith("0 installed; 0 reached");
  expect(answer.text).toContain("First Agent Session | 2 | no data | no data");
});

test("crashes says what its window really covers, and that seeded data has none", async () => {
  const page = await crashesView(sources, { rangeDays: 90, origin: "live" });
  const live = await query({ view: "crashes", days: 90 });
  const seed = await query({ view: "crashes", origin: "seed" });

  expect(live.text).toContain("Last 30 days of live data.");
  expect(live.sections[2]?.rows.map((row) => row.count)).toEqual(
    page.errors.map((row) => row.totalCount)
  );
  expect(seed.text).toStartWith("Crash reports are not part of the seeded backfill.");
});

test("the overview leads with the Regressions page's verdict", async () => {
  const page = await regressionsView(sources, LIVE);
  const { text, sections } = await ask("telemetry_overview", {});
  const regressed = page.rows.filter((row) => row.regressed).map((row) => row.metric.label);
  const [first = ""] = text.split("\n");

  for (const label of regressed) expect(first).toContain(label);
  expect(
    sections[1]?.rows.filter((row) => row.verdict === "regressed").map((row) => row.metric)
  ).toEqual(regressed);
  expect(text).toContain("last 30 days");
});

test("both tools warn when over a tenth of output tokens come from unknown Models", async () => {
  const reports = fixtureReports();

  const unknown = fixtureSources(
    reports.map((report) =>
      report.kind === "hourly"
        ? {
            ...report,
            usage: report.usage.map((entry) => ({ ...entry, model: "custom" as const })),
          }
        : report
    )
  );

  const warning = "100% of output tokens come from Models Polaris doesn't know by name.";

  for (const [name, input] of [
    ["telemetry_query", { view: "tokens" }],
    ["telemetry_overview", {}],
  ] as const) {
    expect((await ask(name, input)).text).not.toContain("know by name");
    expect((await ask(name, input, { sources: () => unknown })).text).toContain(warning);
  }
});

test("a window with no Reports says so instead of showing zeros", async () => {
  const views = ["latency", "budgets", "tokens", "adoption", "onboarding"];

  const answers = await Promise.all(
    views.map((view) => ask("telemetry_query", { view }, { sources: () => fixtureSources([]) }))
  );

  for (const { text, sections } of answers) {
    expect(text).toMatch(/^No (Telemetry Reports|installs) match these filters\./);
    expect(sections.flatMap((section) => section.rows)).toEqual([]);
  }
});

test("no answer holds an Installation ID", async () => {
  const ids = new Set(fixtureReports().map((report) => report.installationId));

  const answers = await Promise.all(
    ["latency", "budgets", "tokens", "adoption", "onboarding", "crashes"].map((view) =>
      query({ view })
    )
  );

  const all = JSON.stringify(answers);
  expect([...ids].filter((id) => all.includes(id))).toEqual([]);
});

test.each([
  [{}, "E-TELEMETRY-INPUT", "view is one of: latency, budgets"],
  [{ view: "latency", days: 14 }, "E-TELEMETRY-INPUT", "days is one of: 7, 30, 90."],
  [{ view: "latency", chanel: "nightly" }, "E-TELEMETRY-INPUT", "The inputs are view, by, days"],
  [{ view: "budgets", by: "model" }, "E-TELEMETRY-BREAKDOWN", "by is performanceClass or day."],
  [{ view: "adoption", by: "day" }, "E-TELEMETRY-BREAKDOWN", "Leave by out for adoption."],
  [{ view: "latency", measure: "turns" }, "E-TELEMETRY-BREAKDOWN", "ask for the tokens view."],
])("%p is refused with its fix, never answered with a default", async (args, code, fix) => {
  const { failed, text } = await query({ ...args });

  expect(failed).toBe(true);
  expect(text).toStartWith(`${code}: `);
  expect(text).toContain(fix);
});

test("a store that fails or isn't configured is an error, not an empty answer", async () => {
  const broken: Sources = {
    ...fixtureSources([]),
    internal: {
      ...fixtureSources([]).internal,
      latencyBy: () => Promise.reject(new Error("axiom said: secret detail")),
    },
  };

  const down = await ask("telemetry_query", { view: "latency" }, { sources: () => broken });
  const unset = await ask("telemetry_query", { view: "latency" }, { sources: () => null });

  expect(down.failed).toBe(true);
  expect(down.text).toContain("Call again in a minute");
  expect(down.text).not.toContain("secret detail");
  expect(unset.text).toContain("TELEMETRY_AXIOM_QUERY_TOKEN");
});

test("the 61st call in a minute is refused, and the next minute isn't", async () => {
  const at = Date.UTC(2030, 0, 1);
  const store = adminStore(env);
  const client = await connect({ store, now: () => at });
  const invalid = { name: "telemetry_query", arguments: {} };

  for (let i = 0; i < 60; i++) await client.callTool(invalid);
  expect(JSON.stringify(await client.callTool(invalid))).toContain("E-TELEMETRY-RATE");
  await client.close();

  const later = await ask("telemetry_query", {}, { store, now: () => at + 60_000 });
  expect(later.text).toStartWith("E-TELEMETRY-INPUT");
});

test("a long report is cut at whole rows, in the text and the structure alike, and says so", () => {
  const rows = Array.from({ length: 2_000 }, (_, i) => ({ day: `day-${i}`, n: i }));

  const { text, structured } = render({
    answer: "Many days.",
    scope: "Live",
    sections: [
      {
        title: "Days",
        columns: [
          { key: "day", label: "Day" },
          { key: "n", label: "N" },
        ],
        rows,
        empty: "None.",
      },
    ],
  });

  const kept = structured.sections[0]?.rows.length ?? 0;

  expect(text.length).toBeLessThanOrEqual(16_000);
  expect(text).toContain(`day-${kept - 1} | `);
  expect(text).not.toContain(`day-${kept} | `);
  expect(text).toContain(`${2_000 - kept} more rows cut`);
});
