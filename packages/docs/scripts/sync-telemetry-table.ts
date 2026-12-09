/**
 * Regenerates the every-metric table in apps/site/content/docs/product-telemetry.mdx from
 * `@polaris/telemetry`'s `metricsTable()`. Pass `--check` to verify without writing.
 */
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { metricsTable } from "@polaris/telemetry";
import {
  TELEMETRY_DOC_SLUG,
  checkMetricsTableDrift,
  syncMetricsTable,
} from "../src/telemetry-metrics";

const root = join(import.meta.dirname, "../../..");

const docPath = join(root, "apps/site/content/docs", `${TELEMETRY_DOC_SLUG}.mdx`);

const checkOnly = process.argv.includes("--check");

const source = await readFile(docPath, "utf8");

const rows = metricsTable();

if (checkOnly) {
  const result = checkMetricsTableDrift(source, rows);

  if (!result.ok) {
    console.error(
      `${TELEMETRY_DOC_SLUG}.mdx metrics table drifted (${result.reason}). Run: bun run --cwd packages/docs telemetry-table`
    );
    process.exit(1);
  }

  console.log(`${TELEMETRY_DOC_SLUG}.mdx metrics table is current (${rows.length} rows).`);
} else {
  const updated = syncMetricsTable(source, rows);

  if (updated !== source) {
    await writeFile(docPath, updated);
    console.log(`Updated ${TELEMETRY_DOC_SLUG}.mdx metrics table (${rows.length} rows).`);
  } else {
    console.log(`${TELEMETRY_DOC_SLUG}.mdx metrics table already current (${rows.length} rows).`);
  }
}
