import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Nav } from "../../components/nav";
import { LICENSE, UNAVAILABLE_MESSAGE } from "../../lib/stats/export";
import { GET } from "./data/[file]/route";
import StatsPage, { generateMetadata } from "./page";

const env = { ...process.env };

beforeEach(() => {
  process.env = {
    ...env,
    NODE_ENV: "production",
    TELEMETRY_AXIOM_QUERY_TOKEN: "test-query-token",
    TELEMETRY_AXIOM_DATASET: "test-telemetry-reports",
    AXIOM_QUERY_DOMAIN: "axiom.invalid",
  };
  delete process.env.AXIOM_TOKEN;
});

afterEach(() => {
  process.env = { ...env };
});

const download = (format: "json" | "csv") => {
  const file = `polaris-stats-7d.${format}`;

  return GET(new Request(`https://polaris.lux.dev/stats/data/${file}`), {
    params: Promise.resolve({ file }),
  });
};

test("a rejected Axiom query leaves /stats and its downloads unavailable with no figures", async () => {
  const upstream = spyOn(globalThis, "fetch").mockRejectedValue(new Error("Axiom is unreachable"));

  try {
    const [page, metadata, json, csv] = await Promise.all([
      StatsPage(),
      generateMetadata(),
      download("json"),
      download("csv"),
    ]);

    expect(upstream).toHaveBeenCalled();
    expect(renderToStaticMarkup(page)).toContain(UNAVAILABLE_MESSAGE);
    expect(metadata.robots).toEqual({ index: false, follow: true });
    expect(json.status).toBe(200);
    expect(await json.json()).toEqual({
      available: false,
      license: LICENSE,
      message: UNAVAILABLE_MESSAGE,
    });
    expect(csv.status).toBe(200);
    expect(csv.headers.get("Content-Type")).toBe("text/csv; charset=utf-8");
    const csvLines = (await csv.text()).trim().split("\n");

    expect(csvLines.filter((line) => !line.startsWith("#"))).toEqual([
      "table,day,group,metric,value",
    ]);
    expect(csvLines).toContain(`# available: false. ${UNAVAILABLE_MESSAGE}`);
  } finally {
    upstream.mockRestore();
  }
});

test("an empty Axiom dataset renders the normal closed-gate page", async () => {
  process.env.TELEMETRY_AXIOM_DATASET = "empty-stats-reports";

  const upstream = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(async () => Response.json({ status: { isPartial: false }, tables: [] }), {
      preconnect: globalThis.fetch.preconnect,
    })
  );

  try {
    expect(renderToStaticMarkup(await StatsPage())).toContain(UNAVAILABLE_MESSAGE);
    expect(await generateMetadata()).toMatchObject({ robots: { index: false, follow: true } });
    expect(upstream).toHaveBeenCalled();
  } finally {
    upstream.mockRestore();
  }
});

test("the shared nav hides Stats on a failed gate check and recovers without fetching a snapshot", async () => {
  const upstream = spyOn(globalThis, "fetch")
    .mockRejectedValueOnce(new Error("Axiom is unreachable"))
    .mockResolvedValueOnce(
      Response.json({
        status: { isPartial: false },
        tables: [{ fields: [{ name: "hosts" }], columns: [[25]] }],
      })
    );

  try {
    const closed = renderToStaticMarkup(await Nav());

    expect(closed).toContain('href="/docs"');
    expect(closed).not.toContain('href="/stats"');
    expect(renderToStaticMarkup(await Nav())).toContain('href="/stats"');
    expect(upstream).toHaveBeenCalledTimes(2);
  } finally {
    upstream.mockRestore();
  }
});
