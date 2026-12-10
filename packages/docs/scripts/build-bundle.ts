/** Writes dist/docs-bundle.json from apps/site/content/docs, and prints its size. */
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Schema } from "effect";
import { buildBundle, siteOrigin } from "../src/build";
import { TELEMETRY_DOC_SLUG, checkMetricsTableDrift } from "../src/telemetry-metrics";

const root = join(import.meta.dirname, "../../..");

const telemetryDoc = await readFile(
  join(root, "apps/site/content/docs", `${TELEMETRY_DOC_SLUG}.mdx`),
  "utf8"
);

const drift = checkMetricsTableDrift(telemetryDoc);

if (!drift.ok)
  throw new Error(
    `${TELEMETRY_DOC_SLUG}.mdx metrics table drifted (${drift.reason}). Run: bun run --cwd packages/docs telemetry-table`
  );

function gitCommit(): string {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

const Manifest = Schema.fromJsonString(Schema.Struct({ version: Schema.String }));

const desktop = Schema.decodeUnknownSync(Manifest)(
  await readFile(join(root, "apps/desktop/package.json"), "utf8")
);

const version = process.env.POLARIS_VERSION ?? desktop.version;

const commit = process.env.VERCEL_GIT_COMMIT_SHA ?? process.env.GITHUB_SHA ?? gitCommit();

const bundle = await buildBundle({
  contentDir: join(root, "apps/site/content/docs"),
  glossaryPath: join(root, "CONTEXT.md"),
  origin: siteOrigin,
  version,
  commit,
});

const out = join(import.meta.dirname, "../dist/docs-bundle.json");

const text = JSON.stringify(bundle);

await mkdir(join(out, ".."), { recursive: true });

await writeFile(out, text);

const kb = (Buffer.byteLength(text) / 1024).toFixed(0);

const gzip = (Bun.gzipSync(text).byteLength / 1024).toFixed(0);

console.log(
  `docs-bundle.json: ${kb} KB (${gzip} KB gzipped), ${bundle.pages.length} pages, ${bundle.sections.length} sections, ${Object.keys(bundle.index.postings).length} terms; ${version} at ${commit.slice(0, 9)}`
);
