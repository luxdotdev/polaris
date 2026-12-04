import { afterEach, expect, test } from "bun:test";
import { Result } from "effect";
import { suiteTempDir } from "../../platform/tempDir.testing.ts";
import { loadAstGrep } from "../../rules/patterns/native.ts";
import { writeFixture } from "../fixtures.testing.ts";
import { environmentLookup } from "./environment.ts";
import type { ExtractJob } from "./extract.ts";
import {
  inProcessExtractor,
  childCounts,
  childExtractor,
  resetChildPeak,
  type Extractor,
} from "./extractor.ts";
import { SCAN_LIMITS, scanCheckout } from "./index.ts";

const dirs = suiteTempDir("exposure-extract-");

const opened: Array<Extractor> = [];

afterEach(() => {
  for (const extractor of opened.splice(0)) extractor.close();
});

const open = () => {
  const extractor = childExtractor();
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
    sourceBytes: 1024 * 1024,
  };
};

test("the child process extracts what the Daemon's thread would", async () => {
  const job = await apiJob();
  const inWorker = await open().extract(job);

  expect(inWorker).toEqual(await inProcessExtractor(await loadAstGrep()).extract(job));
  expect(inWorker.extracted?.routes.length).toBeGreaterThan(0);
});

test("a Service past its deadline is cut off, and the next one gets a fresh child", async () => {
  const job = await apiJob();
  const extractor = open();
  const started = performance.now();

  expect((await extractor.extract(job, { deadlineMs: 1 })).cut).toBe("timeout");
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
    extract: (job) => worker.extract(job, { deadlineMs: job.id === "apps/api" ? 1 : 10_000 }),
    close: worker.close,
  });

  const api = scanned.services.find((service) => service.id === "apps/api");
  const web = scanned.services.find((service) => service.id === "apps/web");

  expect(api?.incomplete).toEqual(["timeout"]);
  expect(api?.routes).toEqual([]);
  expect(api?.origin).toBe("http://localhost:4000");
  expect(web?.routes.length).toBeGreaterThan(0);
});

const until = async (ready: () => boolean) => {
  while (!ready()) await new Promise((resolve) => setTimeout(resolve, 5));
};

test("an abort kills the running child at once and drops the jobs queued behind it", async () => {
  const job = await apiJob();
  const extractor = open();
  const controller = new AbortController();
  resetChildPeak();
  const started = performance.now();

  const outcomes = Promise.allSettled([
    extractor.extract(job, {}, controller.signal),
    extractor.extract(job, {}, controller.signal),
  ]);

  await until(() => childCounts().live === 1);
  controller.abort(new Error("scan abandoned"));

  expect((await outcomes).map((outcome) => outcome.status)).toEqual(["rejected", "rejected"]);
  expect(childCounts()).toEqual({ live: 0, peak: 1 });
  expect(performance.now() - started).toBeLessThan(5_000);
});

test("a route too long to send back is dropped, and the Service says routes are missing", async () => {
  const root = dirs();

  writeFixture(root, {
    "server.ts": `import express from "express";
const app = express();
app.get("/${"a".repeat(2_000)}", (req, res) => res.send("long"));
app.get("/short", (req, res) => res.send("ok"));
`,
  });

  const job: ExtractJob = { ...(await apiJob()), root, id: ".", paths: ["server.ts"] };
  const { extracted } = await inProcessExtractor(await loadAstGrep()).extract(job);

  expect(extracted?.routes.map((route) => route.path)).toEqual(["/short"]);
  expect(extracted?.incomplete).toEqual(["routes"]);
});

test("a child over its memory cap is killed, and the next Service gets a fresh one", async () => {
  const job = await apiJob();
  const extractor = open();
  const started = performance.now();

  expect((await extractor.extract(job, { memoryBytes: 1 })).cut).toBe("memory");
  expect(performance.now() - started).toBeLessThan(2_000);
  expect(childCounts().live).toBe(0);
  expect((await extractor.extract(job)).extracted?.routes.length).toBeGreaterThan(0);
});

/** An extractor that records each Service it's asked for, and never checks the signal. */
const recording = (onExtract: (job: ExtractJob) => void = () => {}) => {
  const asked: Array<string> = [];

  const extractor: Extractor = {
    extract: async (job) => {
      asked.push(job.id);
      onExtract(job);

      return {
        cut: null,
        extracted: { routes: [], incomplete: [], origin: null, originSource: null, sourceBytes: 0 },
      };
    },
    close: () => {},
  };

  return { asked, extractor };
};

test("a scan cancelled before extraction starts asks for no Service", async () => {
  const root = dirs();
  writeFixture(root);
  const controller = new AbortController();
  const { asked, extractor } = recording();

  const scanning = scanCheckout(
    root,
    async () => {
      controller.abort(new Error("abandoned"));

      return {};
    },
    SCAN_LIMITS,
    extractor,
    controller.signal
  );

  await Promise.resolve(expect(scanning).rejects.toThrow("abandoned"));
  expect(asked).toEqual([]);
});

test("a scan cancelled between Services asks for no more", async () => {
  const root = dirs();
  writeFixture(root);
  const controller = new AbortController();
  const { asked, extractor } = recording(() => controller.abort(new Error("abandoned")));
  const scanning = scanCheckout(root, async () => ({}), SCAN_LIMITS, extractor, controller.signal);

  await Promise.resolve(expect(scanning).rejects.toThrow("abandoned"));
  expect(asked.length).toBe(1);
});
