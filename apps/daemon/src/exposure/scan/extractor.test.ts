import { afterEach, expect, test } from "bun:test";
import { Result } from "effect";
import { suiteTempDir } from "../../platform/tempDir.testing.ts";
import { loadAstGrep } from "../../rules/patterns/native.ts";
import { writeFixture } from "../fixtures.testing.ts";
import { environmentLookup } from "./environment.ts";
import type { ExtractJob } from "./extract.ts";
import { inProcessExtractor, workerExtractor, type Extractor } from "./extractor.ts";
import { SCAN_LIMITS, scanCheckout } from "./index.ts";

const dirs = suiteTempDir("exposure-extract-");

const opened: Array<Extractor> = [];

afterEach(() => {
  for (const extractor of opened.splice(0)) extractor.close();
});

const open = () => {
  const extractor = workerExtractor();
  opened.push(extractor);

  return extractor;
};

const apiJob = async (): Promise<ExtractJob> => {
  const root = dirs();
  writeFixture(root);

  return {
    root,
    id: "apps/api",
    name: "api",
    frameworks: ["express"],
    scripts: {},
    dockerfile: null,
    environment: {},
    paths: ["apps/api/src/server.ts", "apps/api/src/routes/orders.ts", "apps/api/src/auth.ts"],
  };
};

test("the worker extracts what the Daemon's thread would", async () => {
  const job = await apiJob();
  const inWorker = await open().extract(job);

  expect(inWorker).toEqual(await inProcessExtractor(await loadAstGrep()).extract(job));
  expect(inWorker.extracted?.routes.length).toBeGreaterThan(0);
});

test("a Service past its deadline is cut off, and the next one gets a fresh worker", async () => {
  const job = await apiJob();
  const extractor = open();
  const started = performance.now();

  expect((await extractor.extract(job, 1)).cut).toBe("timeout");
  expect(performance.now() - started).toBeLessThan(1_000);

  const next = await extractor.extract(job);

  expect(next.extracted?.routes.length).toBeGreaterThan(0);
});

test("a scan reports a Service that timed out as incomplete and still scans the rest", async () => {
  const root = dirs();
  writeFixture(root);
  const lookup = await environmentLookup(root, undefined);

  if (Result.isFailure(lookup)) throw new Error(lookup.failure.message);
  const worker = open();

  const scanned = await scanCheckout(root, lookup.success, SCAN_LIMITS, {
    extract: (job) => worker.extract(job, job.id === "apps/api" ? 1 : 10_000),
    close: worker.close,
  });

  const api = scanned.services.find((service) => service.id === "apps/api");
  const web = scanned.services.find((service) => service.id === "apps/web");

  expect(api?.incomplete).toEqual(["timeout"]);
  expect(api?.routes).toEqual([]);
  expect(api?.origin).toBe("http://localhost:4000");
  expect(web?.routes.length).toBeGreaterThan(0);
});
