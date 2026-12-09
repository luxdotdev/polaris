import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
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

const { default: LatencyPage } = await import("./latency/page");

const { default: BudgetsPage } = await import("./budgets/page");

const { default: TokensPage } = await import("./tokens/page");

const { default: AdoptionPage } = await import("./adoption/page");

const { default: OnboardingPage } = await import("./onboarding/page");

const { default: CrashesPage } = await import("./crashes/page");

const { default: RegressionsPage } = await import("./regressions/page");

const { default: TelemetryIndex } = await import("./page");

const { generateMetadata: latencyMetadata } = await import("./latency/page");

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

/** Polaris Cloud's `/v1/me`: the "admin-token" session is person p_admin, "member-token" p_member. */
const accountServer = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const auth = new Headers(init?.headers).get("Authorization");

  const url = input instanceof Request ? input.url : input.toString();

  if (!url.endsWith("/v1/me")) return new Response(null, { status: 404 });

  if (auth === "Bearer admin-token") return Response.json({ personId: "p_admin", login: "admin" });

  if (auth === "Bearer member-token")
    return Response.json({ personId: "p_member", login: "member" });

  return new Response(null, { status: 401 });
};

beforeEach(() => {
  process.env.TELEMETRY_ADMIN_PERSON_IDS = "p_admin";
  delete process.env.TELEMETRY_DEV_ADMIN;
  delete process.env.TELEMETRY_AXIOM_QUERY_TOKEN;
  globalThis.fetch = Object.assign(accountServer, { preconnect: realFetch.preconnect });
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

      sessionCookie = "member-token";
      expect(await digestOf(render(page))).toContain("NEXT_HTTP_ERROR_FALLBACK;404");

      sessionCookie = "admin-token";
      expect(await digestOf(render(page))).toBe("rendered");
    }
  );

  test("a page's title is gated too, so a 404 never names the dashboard", async () => {
    expect(await digestOf(latencyMetadata())).toContain("NEXT_HTTP_ERROR_FALLBACK;404");

    sessionCookie = "admin-token";
    expect((await latencyMetadata()).title).toBe("Latency · Product telemetry");
  });

  test("the index is a 404 for non-admins and sends admins to Latency", async () => {
    const index = () => TelemetryIndex();

    expect(await digestOf(index())).toContain("NEXT_HTTP_ERROR_FALLBACK;404");

    sessionCookie = "admin-token";
    expect(await digestOf(index())).toContain("/telemetry/latency");
  });
});

describe("pages on the seeded fixtures", () => {
  beforeEach(() => {
    sessionCookie = "admin-token";
  });

  test("every page shows its own metric family and the origin filter", async () => {
    const expected = {
      latency: ["Latency by Model", "TTFT p50", "Turn p95", "claude-opus-5-5"],
      budgets: ["Desktop App budgets", "Workspace switch p95", "By Performance Class"],
      tokens: ["Model share by output tokens", "claude-opus-5-5", "Claude Code"],
      adoption: ["Feature adoption", "orchestrator", "mission-control"],
      onboarding: ["Onboarding funnel", "First completed Turn", "Returned on a second day"],
      crashes: ["Crashes by tag", "Crashes by day", "Other error tags"],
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

  test("an unknown filter value falls back to the default instead of failing", async () => {
    const html = await render(LatencyPage, { origin: "elsewhere", range: "12", by: "nope" });

    expect(html).toMatch(/aria-current="true"[^>]*>Live</);
    expect(html).toMatch(/aria-current="true"[^>]*>30 days</);
    expect(html).toContain("Latency by Model");
  });
});

describe("without a source", () => {
  test("production with no Axiom token says what to set rather than showing fixtures", async () => {
    sessionCookie = "admin-token";
    process.env = { ...process.env, NODE_ENV: "production" };

    expect(await render(LatencyPage)).toContain("TELEMETRY_AXIOM_QUERY_TOKEN");
  });
});
