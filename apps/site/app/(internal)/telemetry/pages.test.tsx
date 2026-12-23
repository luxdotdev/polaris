import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { ReactElement } from "react";
import { Option, Schema } from "effect";
import { renderToStaticMarkup } from "react-dom/server";

let sessionCookie: string | undefined;

void mock.module("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "polaris_telemetry_session" && sessionCookie !== undefined
        ? { name, value: sessionCookie }
        : undefined,
  }),
}));

const { issueSession } = await import("../../../lib/telemetry/adminSession");

const { default: LatencyPage } = await import("./(dashboards)/latency/page");

const { default: BudgetsPage } = await import("./(dashboards)/budgets/page");

const { default: TokensPage } = await import("./(dashboards)/tokens/page");

const { default: AdoptionPage } = await import("./(dashboards)/adoption/page");

const { default: OnboardingPage } = await import("./(dashboards)/onboarding/page");

const { default: CrashesPage } = await import("./(dashboards)/crashes/page");

const { default: RegressionsPage } = await import("./(dashboards)/regressions/page");

const { default: TelemetryIndex } = await import("./(dashboards)/page");

const { generateMetadata: latencyMetadata } = await import("./(dashboards)/latency/page");

type Page = (props: { searchParams: Promise<Record<string, string>> }) => Promise<ReactElement>;

const PAGES: ReadonlyArray<readonly [string, Page]> = [
  ["latency", LatencyPage],
  ["budgets", BudgetsPage],
  ["tokens", TokensPage],
  ["adoption", AdoptionPage],
  ["onboarding", OnboardingPage],
  ["crashes", CrashesPage],
  ["regressions", RegressionsPage],
];

const realFetch = globalThis.fetch;

const savedEnv = { ...process.env };

const SECRET = "test-secret-0123456789abcdefghijklmnopqrstuv";

const { adminStore } = await import("../../../lib/telemetry/adminStore");

const generation = await adminStore({ NODE_ENV: "test" })?.generationForSignIn();

if (generation === undefined) throw new Error("Test admin store is missing");

const sessionFor = (personId: string) =>
  issueSession(new TextEncoder().encode(SECRET), personId, generation);

/** Pages never reach Polaris Cloud per request: any fetch fails the render. */
const noNetwork = async (): Promise<Response> => {
  throw new Error("a dashboard request reached the network");
};

beforeEach(() => {
  Object.assign(process.env, { NODE_ENV: "test" });

  for (const name of ["KV_REST_API_URL", "UPSTASH_REDIS_REST_URL"]) delete process.env[name];
  process.env.TELEMETRY_ADMIN_PERSON_IDS = "p_admin";
  process.env.TELEMETRY_ADMIN_SESSION_SECRET = SECRET;
  delete process.env.TELEMETRY_DEV_ADMIN;
  delete process.env.TELEMETRY_AXIOM_QUERY_TOKEN;
  globalThis.fetch = Object.assign(noNetwork, { preconnect: realFetch.preconnect });
  sessionCookie = undefined;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  process.env = { ...savedEnv };
});

const render = async (page: Page, params: Record<string, string> = {}) =>
  renderToStaticMarkup(await page({ searchParams: Promise.resolve(params) }));

const decodeDigest = Schema.decodeUnknownOption(Schema.Struct({ digest: Schema.String }));

const digestOf = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise;
  } catch (error) {
    return Option.getOrElse(decodeDigest(error), () => ({ digest: "no digest" })).digest;
  }

  return "rendered";
};

describe("the admin gate", () => {
  test.each(PAGES)(
    "%s is a 404 without a session and for a member off the allowlist",
    async (_, page) => {
      expect(await digestOf(render(page))).toContain("NEXT_HTTP_ERROR_FALLBACK;404");

      sessionCookie = sessionFor("p_member");
      expect(await digestOf(render(page))).toContain("NEXT_HTTP_ERROR_FALLBACK;404");

      sessionCookie = sessionFor("p_admin");
      expect(await digestOf(render(page))).toBe("rendered");
    }
  );

  test("a page's title is gated too, so a 404 never names the dashboard", async () => {
    expect(await digestOf(latencyMetadata())).toContain("NEXT_HTTP_ERROR_FALLBACK;404");

    sessionCookie = sessionFor("p_admin");
    expect((await latencyMetadata()).title).toBe("Latency · Product telemetry");
  });

  test("the index is a 404 for non-admins and sends admins to Latency", async () => {
    const index = () => TelemetryIndex();

    expect(await digestOf(index())).toContain("NEXT_HTTP_ERROR_FALLBACK;404");

    sessionCookie = sessionFor("p_admin");
    expect(await digestOf(index())).toContain("/telemetry/latency");
  });
});

describe("pages on the seeded fixtures", () => {
  beforeEach(() => {
    sessionCookie = sessionFor("p_admin");
  });

  test("every page shows its own metric family and the origin filter", async () => {
    const expected = {
      latency: ["Latency by Model", "TTFT p50", "Turn p95", "claude-opus-5-5"],
      budgets: ["Desktop App budgets", "Workspace switch p95", "By Performance Class"],
      tokens: ["Model share by output tokens", "claude-opus-5-5", "Claude Code"],
      adoption: ["Feature adoption", "orchestrator", "mission-control"],
      onboarding: ["Onboarding funnel", "First completed Turn", "Returned on a second day"],
      crashes: ["Crashes by tag", "Crashes by day", "Hourly error tags"],
      regressions: ["Nightly against Stable", "Axiom monitors", "Turn duration"],
    } satisfies Record<string, ReadonlyArray<string>>;

    expect(Object.keys(expected)).toEqual(PAGES.map(([slug]) => slug));

    for (const [slug, texts] of Object.entries(expected)) {
      const page = PAGES.find(([name]) => name === slug)?.[1];

      if (page === undefined) throw new Error(`no page for ${slug}`);

      const html = await render(page);

      for (const text of texts) expect(html).toContain(text);
      expect(html).toContain("Seeded fixtures");
      expect(html).toMatch(/aria-current="true"[^>]*>Live</);
    }
  });

  test("the origin filter changes what's counted: seed only, live only, both", async () => {
    const turns = async (origin: string) => {
      const html = await render(TokensPage, { origin, measure: "turns" });
      const match = /([\d.,]+[KM]?) turns across/.exec(html);

      return match?.[1];
    };

    const [live, seed, both] = await Promise.all([turns("live"), turns("seed"), turns("both")]);

    for (const shown of [live, seed, both]) expect(shown).toMatch(/^\d/);
    expect(new Set([live, seed, both]).size).toBe(3);
  });

  test("latency switches dimension and names Harnesses and Performance Classes", async () => {
    const byHarness = await render(LatencyPage, { by: "harness" });
    const byClass = await render(LatencyPage, { by: "performanceClass" });

    expect(byHarness).toContain("Latency by Harness");
    expect(byHarness).toContain("Claude Code");
    expect(byClass).toContain("Latency by Performance Class");
    expect(byClass).toMatch(/>(Low|Mid|High)</);
  });

  test("model share shows the split and can narrow by what started the session", async () => {
    const all = await render(TokensPage, { measure: "turns" });
    const scoped = await render(TokensPage, { measure: "turns", sessionStart: "interactive" });
    const total = (html: string) => /([\d.,]+[KM]?) turns across/.exec(html)?.[1];

    expect(all).toContain("Model usage by session start");
    expect(all).toContain("Constellation worker");
    expect(scoped).toContain("Model share by turns · Interactive");
    expect(scoped).toContain("Show all session starts");
    expect(total(all)).toMatch(/^\d/);
    expect(total(scoped)).toMatch(/^\d/);
    expect(total(scoped)).not.toBe(total(all));
    expect(scoped).toContain("measure=outputTokens&amp;sessionStart=interactive");
  });

  test("version and Performance Class filter latency and persist through dashboard links", async () => {
    const html = await render(LatencyPage, {
      by: "channel",
      appVersion: " 0.14.0 ",
      performanceClass: "mid",
    });

    expect(html).toContain('name="appVersion"');
    expect(html).toContain('value="0.14.0"');
    expect(html).toContain("appVersion=0.14.0&amp;performanceClass=mid&amp;by=harness");
    expect(html).toContain(
      "/telemetry/budgets?origin=live&amp;range=30&amp;channel=all&amp;appVersion=0.14.0&amp;performanceClass=mid"
    );
    expect(html).toMatch(/<td[^>]*>Stable<\/td>/);
    expect(html).not.toMatch(/<td[^>]*>Nightly<\/td>/);

    const none = await render(LatencyPage, { appVersion: "999.0.0" });

    expect(none).toContain("No Reports match these filters.");
  });

  test("an unknown filter value falls back to the default instead of failing", async () => {
    const html = await render(LatencyPage, {
      origin: "elsewhere",
      range: "12",
      by: "nope",
      appVersion: "not-a-version",
      performanceClass: "fast",
    });

    expect(html).toMatch(/aria-current="true"[^>]*>Live</);
    expect(html).toMatch(/aria-current="true"[^>]*>30 days</);
    expect(html).toContain("Latency by Model");
    expect(html).not.toContain("not-a-version");
    expect(html).not.toContain("performanceClass=fast");
  });
});

describe("without a source", () => {
  test("production with no Axiom token says what to set rather than showing fixtures", async () => {
    sessionCookie = sessionFor("p_admin");
    const redis = "https://redis.example.test";

    process.env = {
      ...process.env,
      NODE_ENV: "production",
      KV_REST_API_URL: redis,
      KV_REST_API_TOKEN: "synthetic",
    };
    globalThis.fetch = Object.assign(
      async (url: string | URL | Request) =>
        url === `${redis}/multi-exec` ? Response.json([{ result: generation }]) : noNetwork(),
      { preconnect: realFetch.preconnect }
    );

    expect(await render(LatencyPage)).toContain("TELEMETRY_AXIOM_QUERY_TOKEN");
  });
});

const decodeAxiomRequest = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ apl: Schema.String, startTime: Schema.String, endTime: Schema.String })
  )
);

test.each([
  ["latency", LatencyPage, "No Reports match these filters."],
  ["budgets", BudgetsPage, "No Reports match these filters."],
  ["tokens", TokensPage, "0 output tokens across 0 days"],
  ["adoption", AdoptionPage, "of 0 that reported"],
  ["onboarding", OnboardingPage, "Onboarding funnel"],
  ["crashes", CrashesPage, "No crash reports match these filters."],
  ["regressions", RegressionsPage, "No metric regressed on Nightly."],
] as const)(
  "an empty Axiom dataset renders the %s dashboard without data",
  async (slug, page, text) => {
    let queries = 0;

    sessionCookie = sessionFor("p_admin");
    // Its own token, so no other page's cached aggregates answer for this one.
    process.env.TELEMETRY_AXIOM_QUERY_TOKEN = `test-empty-token-${slug}`;
    process.env.TELEMETRY_AXIOM_DATASET = "empty-reports";
    globalThis.fetch = Object.assign(
      async () => {
        queries += 1;

        return Response.json({ status: { isPartial: false }, tables: [] });
      },
      { preconnect: realFetch.preconnect }
    );

    expect(await render(page)).toContain(text);
    expect(queries).toBeGreaterThan(0);
  }
);

test("Axiom aggregates are reused only for the same normalized filters and window after the gate", async () => {
  process.env.TELEMETRY_AXIOM_QUERY_TOKEN = "test-cache-token";
  process.env.TELEMETRY_AXIOM_DATASET = "cache-reports";
  const windows: Array<ReturnType<typeof decodeAxiomRequest>> = [];
  const now = Date.parse("2026-12-09T12:01:00.000Z");
  const clock = spyOn(Date, "now").mockReturnValue(now);
  globalThis.fetch = Object.assign(
    async (_url: Parameters<typeof realFetch>[0], init?: RequestInit) => {
      windows.push(decodeAxiomRequest(init?.body));

      return Response.json({
        status: { isPartial: false },
        tables: [
          {
            fields: [{ name: "bucket" }, { name: "activeHosts" }, { name: "turns" }],
            columns: [["aggregate-model"], [6], [12]],
          },
        ],
      });
    },
    { preconnect: realFetch.preconnect }
  );

  try {
    const selection = { appVersion: " 1.2.3 ", performanceClass: "mid" };

    sessionCookie = sessionFor("p_admin");

    const [first, cached] = await Promise.all([
      render(LatencyPage, selection),
      render(LatencyPage, { performanceClass: "mid", appVersion: "1.2.3", unrelated: "ignored" }),
    ]);

    expect(first).toContain("aggregate-model");
    expect(cached).toContain("aggregate-model");
    expect(windows).toHaveLength(1);
    expect(windows[0]?.apl).toContain('column_ifexists("appVersion", "") == "1.2.3"');
    expect(windows[0]?.apl).toContain(
      'column_ifexists("environment.performanceClass", "") == "mid"'
    );

    sessionCookie = undefined;
    expect(await digestOf(render(LatencyPage, selection))).toContain(
      "NEXT_HTTP_ERROR_FALLBACK;404"
    );
    expect(windows).toHaveLength(1);

    sessionCookie = sessionFor("p_admin");
    await render(LatencyPage, { ...selection, by: "harness" });
    await render(LatencyPage, { ...selection, performanceClass: "low" });
    expect(windows).toHaveLength(3);

    clock.mockReturnValue(now + 5 * 60 * 1000);
    await render(LatencyPage, selection);
    expect(windows).toHaveLength(4);
    expect(windows[3]?.endTime).not.toBe(windows[0]?.endTime);
  } finally {
    clock.mockRestore();
  }
});
