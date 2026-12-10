import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  mock,
  setDefaultTimeout,
  spyOn,
  test,
} from "bun:test";
import type { Metadata } from "next";
import type { ReactElement, ReactNode } from "react";
import { Option, Schema } from "effect";
import { renderToStaticMarkup } from "react-dom/server";

// Building fixture snapshots takes seconds each.
setDefaultTimeout(60_000);

// Each snapshot build regenerates the fixtures; generate each distinct set once for the file.
const realFixtures = { ...(await import("@polaris/telemetry/fixtures")) };

const generated = new Map<string, ReturnType<typeof realFixtures.generateTelemetryFixtures>>();

void mock.module("@polaris/telemetry/fixtures", () => ({
  ...realFixtures,
  generateTelemetryFixtures: (
    ...args: Parameters<typeof realFixtures.generateTelemetryFixtures>
  ) => {
    const key = JSON.stringify(args);
    const hit = generated.get(key);

    if (hit !== undefined) return hit;

    const fresh = realFixtures.generateTelemetryFixtures(...args);

    generated.set(key, fresh);

    return fresh;
  },
}));

let sessionCookie: string | undefined;

void mock.module("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "polaris_telemetry_session" && sessionCookie !== undefined
        ? { name, value: sessionCookie }
        : undefined,
  }),
}));

const { issueSession } = await import("../../../../lib/telemetry/adminSession");

const { default: PreviewIndex, generateMetadata: indexMetadata } = await import("./page");

const { default: PreviewLayout } = await import("./[origin]/layout");

const models = await import("./[origin]/page");

const labs = await import("./[origin]/labs/page");

const harnesses = await import("./[origin]/harnesses/page");

const about = await import("./[origin]/about/page");

const { GET: previewDownload } = await import("./[origin]/data/[file]/route");

const { GET: publicDownload } = await import("../../../stats/data/[file]/route");

const { publicStatusOf, publicStatusText, previewSnapshot } = await import("./_lib/preview").then(
  async (lib) => ({ ...lib, ...(await import("./_components/banner")) })
);

type Params = Promise<{ readonly origin: string }>;

type Page = (props: { params: Params }) => Promise<ReactElement>;

const PAGES: ReadonlyArray<readonly [string, Page, () => Promise<Metadata>]> = [
  ["Models", models.default, models.generateMetadata],
  ["Labs", labs.default, labs.generateMetadata],
  ["Harnesses", harnesses.default, harnesses.generateMetadata],
  ["About this data", about.default, about.generateMetadata],
];

const SECRET = "test-secret-0123456789abcdefghijklmnopqrstuv";

const savedEnv = { ...process.env };

const { adminStore } = await import("../../../../lib/telemetry/adminStore");

const generation = await adminStore({ NODE_ENV: "test" })?.generationForSignIn();

if (generation === undefined) throw new Error("Test admin store is missing");

const sessionFor = (personId: string) =>
  issueSession(new TextEncoder().encode(SECRET), personId, generation);

// The first build generates the fixtures; do it here, with its own budget, not in a test's.
beforeAll(async () => {
  Object.assign(process.env, { NODE_ENV: "test" });
  await previewSnapshot("both");
}, 120_000);

beforeEach(() => {
  Object.assign(process.env, { NODE_ENV: "test" });

  for (const name of ["KV_REST_API_URL", "UPSTASH_REDIS_REST_URL"]) delete process.env[name];
  process.env.TELEMETRY_ADMIN_PERSON_IDS = "p_admin";
  process.env.TELEMETRY_ADMIN_SESSION_SECRET = SECRET;
  delete process.env.TELEMETRY_DEV_ADMIN;
  delete process.env.TELEMETRY_AXIOM_QUERY_TOKEN;
  delete process.env.TELEMETRY_AXIOM_DATASET;
  sessionCookie = undefined;
});

afterEach(() => {
  process.env = { ...savedEnv };
});

const params = (origin: string): Params => Promise.resolve({ origin });

const decodeDigest = Schema.decodeUnknownOption(Schema.Struct({ digest: Schema.String }));

const digestOf = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise;
  } catch (error) {
    return Option.getOrElse(decodeDigest(error), () => ({ digest: "no digest" })).digest;
  }

  return "rendered";
};

const NOT_FOUND = "NEXT_HTTP_ERROR_FALLBACK;404";

const download = (origin: string, file: string) =>
  previewDownload(new Request(`https://polaris.lux.dev/telemetry/stats/${origin}/data/${file}`), {
    params: Promise.resolve({ origin, file }),
  });

const layout = (origin: string, children: ReactNode = null) =>
  PreviewLayout({ children, params: params(origin) });

const VISITORS = [
  ["no session", undefined],
  ["a member off the allowlist", "p_member"],
] as const;

describe("the admin gate", () => {
  test.each(VISITORS)("with %s every view, its title and the layout are a 404", async (_, who) => {
    sessionCookie = who === undefined ? undefined : sessionFor(who);

    for (const [, page, metadata] of PAGES) {
      expect(await digestOf(page({ params: params("both") }))).toContain(NOT_FOUND);
      expect(await digestOf(metadata())).toContain(NOT_FOUND);
    }

    expect(await digestOf(layout("both"))).toContain(NOT_FOUND);
    expect(await digestOf(PreviewIndex())).toContain(NOT_FOUND);
    expect(await digestOf(indexMetadata())).toContain(NOT_FOUND);
  });

  test.each(VISITORS)("with %s downloads are a private 404 with no figures", async (_, who) => {
    sessionCookie = who === undefined ? undefined : sessionFor(who);
    const response = await download("both", "polaris-stats-30d.json");

    expect(response.status).toBe(404);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await response.text()).toBe("Not found");
  });

  test("an admin sees every view, titled as the preview and kept out of search", async () => {
    sessionCookie = sessionFor("p_admin");

    for (const [title, page, metadata] of PAGES) {
      expect(await digestOf(page({ params: params("both") }))).toBe("rendered");
      expect(await metadata()).toEqual({
        title: `${title} · Public stats · Product telemetry`,
        robots: { index: false, follow: false },
      });
    }
  });

  test("a failing source leaves the signed-in layout and preview available without figures", async () => {
    sessionCookie = sessionFor("p_admin");
    process.env.TELEMETRY_AXIOM_QUERY_TOKEN = "test-query-token";
    process.env.TELEMETRY_AXIOM_DATASET = "unavailable-preview";
    const fetcher = spyOn(globalThis, "fetch").mockRejectedValue(new Error("Axiom is unreachable"));

    try {
      const [frame, page] = await Promise.all([
        layout("both"),
        models.default({ params: params("both") }),
      ]);

      expect(renderToStaticMarkup(frame)).toContain("the stats source is temporarily unavailable");
      expect(renderToStaticMarkup(page)).toContain("No stats figures are available");
    } finally {
      fetcher.mockRestore();
    }
  });

  test("an admin's download is private and never stored", async () => {
    sessionCookie = sessionFor("p_admin");
    const response = await download("both", "polaris-stats-7d.csv");

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  });

  test("an unknown origin is a 404 even for an admin", async () => {
    sessionCookie = sessionFor("p_admin");

    expect(await digestOf(models.default({ params: params("elsewhere") }))).toContain(NOT_FOUND);
    expect((await download("elsewhere", "polaris-stats-7d.json")).status).toBe(404);
  });
});

const decodeExport = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      floorHosts: Schema.Number,
      headline: Schema.Struct({ turns: Schema.Number }),
      speed: Schema.Array(Schema.Struct({ group: Schema.String })),
      harnesses: Schema.Array(Schema.Struct({ harness: Schema.String })),
    })
  )
);

type Export = ReturnType<typeof decodeExport>;

const modelsOf = (body: Export) => body.speed.map((row) => row.group);

const harnessesOf = (body: Export) => body.harnesses.map((row) => row.harness);

const onlyIn = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) =>
  a.filter((item) => !b.includes(item));

describe("the floor is off", () => {
  test("Models and Harnesses the public page groups as Other are named here", async () => {
    sessionCookie = sessionFor("p_admin");
    const file = "polaris-stats-90d.json";

    const preview = decodeExport(await (await download("live", file)).text());

    const published = decodeExport(
      await (
        await publicDownload(new Request(`https://polaris.lux.dev/stats/data/${file}`), {
          params: Promise.resolve({ file }),
        })
      ).text()
    );

    expect(preview.floorHosts).toBe(0);
    expect(published.floorHosts).toBe(25);
    expect(onlyIn(modelsOf(preview), modelsOf(published)).length).toBeGreaterThan(0);
    expect(harnessesOf(published)).toContain("Other");
    expect(harnessesOf(preview)).not.toContain("Other");
    expect(onlyIn(harnessesOf(preview), harnessesOf(published)).length).toBeGreaterThan(0);
  });
});

describe("the origin filter", () => {
  beforeEach(() => {
    sessionCookie = sessionFor("p_admin");
  });

  test("defaults to Both", async () => {
    expect(await digestOf(PreviewIndex())).toContain("/telemetry/stats/both");

    const html = renderToStaticMarkup(await layout("both"));

    expect(html).toMatch(/aria-current="true"[^>]*>Both</);
  });

  test("Live and Seed count apart, and Both is their sum", async () => {
    const turns = async (origin: string) =>
      decodeExport(await (await download(origin, "polaris-stats-30d.json")).text()).headline.turns;

    const [live, seed, both] = await Promise.all([turns("live"), turns("seed"), turns("both")]);

    expect(live).toBeGreaterThan(0);
    expect(seed).toBeGreaterThan(0);
    expect(both).toBe(live + seed);
  });
});

describe("the public page banner", () => {
  test("says the page is live with the live Hosts it counts, whatever origin is in view", async () => {
    sessionCookie = sessionFor("p_admin");

    for (const origin of ["seed", "both"]) {
      const html = renderToStaticMarkup(await layout(origin));

      expect(html).toMatch(
        /The public page is live: \d+ live Hosts reported on [^<]+ \(sample data\), of the 25 it needs\./
      );
    }
  });

  test("hidden under 25 live Hosts, live at 25", async () => {
    const snapshot = await previewSnapshot("live");

    if (snapshot === null) throw new Error("no fixture snapshot");

    const at = (hosts: number) =>
      publicStatusText(publicStatusOf({ ...snapshot, sample: false, latestDayHosts: hosts }));

    expect(at(24)).toStartWith("The public page is hidden: 24 live Hosts reported on");
    expect(at(24)).toEndWith(", of the 25 it needs.");
    expect(at(25)).toStartWith("The public page is live: 25 live Hosts");
  });

  test("names the variables to set when there is no stats source", () => {
    expect(publicStatusText(publicStatusOf(null))).toBe(
      "The public page is hidden: no stats source is configured. Set TELEMETRY_AXIOM_QUERY_TOKEN and TELEMETRY_AXIOM_DATASET."
    );
  });
});
