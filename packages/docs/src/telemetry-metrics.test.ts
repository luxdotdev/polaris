import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { metricsTable } from "@polaris/telemetry";
import { siteOrigin } from "./build";
import { pageMarkdown, sectionSpans } from "./markdown";
import { findDoc } from "./pages";
import {
  METRICS_TABLE_END,
  METRICS_TABLE_START,
  TELEMETRY_DOC_SLUG,
  checkMetricsTableDrift,
  extractMetricsTable,
  syncMetricsTable,
} from "./telemetry-metrics";

const contentDir = join(import.meta.dirname, "../../../apps/site/content/docs");

const telemetryPath = join(contentDir, `${TELEMETRY_DOC_SLUG}.mdx`);

describe("product-telemetry every-metric table", () => {
  test("is registered in the TOC and matches metricsTable() with zero drift", async () => {
    const doc = findDoc(TELEMETRY_DOC_SLUG);

    expect(doc?.page.slug).toBe("product-telemetry");

    const source = await readFile(telemetryPath, "utf8");
    const rows = metricsTable();
    const drift = checkMetricsTableDrift(source, rows);

    expect(drift).toEqual({ ok: true });

    const markdown = pageMarkdown(
      { ...(doc?.page ?? { slug: "", title: "", description: "" }), group: doc?.group ?? "" },
      source,
      siteOrigin,
      { footer: false }
    );

    const spans = sectionSpans(markdown, doc?.page.title ?? "");
    const everyMetric = spans.find((span) => span.anchor === "every-metric");

    expect(everyMetric?.heading).toBe("Every metric");

    const sectionBody = markdown.slice(everyMetric?.start ?? 0, everyMetric?.end ?? 0);

    for (const row of rows) expect(sectionBody).toContain(`\`${row.name}\``);
  });

  test("fails drift detection when a schema field is added, removed, or edited", async () => {
    const source = await readFile(telemetryPath, "utf8");
    const rows = metricsTable();
    const table = extractMetricsTable(source);

    expect(table).not.toBeNull();

    const withoutLastRow = source.replace(/\n\| `errors\[\]\.count`[^\n]*/, "");

    expect(checkMetricsTableDrift(withoutLastRow, rows).ok).toBe(false);

    const editedTier = source.replace(
      "| `cpuProfileId` | hex id (32-64 chars) | `cpuProfiles` |",
      "| `cpuProfileId` | hex id (32-64 chars) | `usageMetrics` |"
    );

    expect(checkMetricsTableDrift(editedTier, rows).ok).toBe(false);

    const withSchemaAddition = checkMetricsTableDrift(source, [
      ...rows,
      {
        name: "hypotheticalNewMetric",
        type: "integer (>= 0)",
        tier: "usageMetrics",
        description: "Unsynced schema addition.",
      },
    ]);

    expect(withSchemaAddition.ok).toBe(false);

    const withoutMarkers = source.replace(METRICS_TABLE_START, "").replace(METRICS_TABLE_END, "");

    expect(checkMetricsTableDrift(withoutMarkers, rows)).toMatchObject({
      ok: false,
      reason: "missing-markers",
    });
  });

  test("syncMetricsTable restores a drifted page back to exact schema parity", async () => {
    const source = await readFile(telemetryPath, "utf8");
    const drifted = source.replace(/\n\| `errors\[\]\.count`[^\n]*/, "");

    expect(checkMetricsTableDrift(drifted).ok).toBe(false);
    expect(syncMetricsTable(drifted)).toBe(source);
    expect(checkMetricsTableDrift(syncMetricsTable(drifted)).ok).toBe(true);
  });
});
