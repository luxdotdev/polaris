/**
 * One Service's routes and origin from its source files: the part of a scan that runs
 * repository code through parsers and patterns, so it runs in the scan worker (`worker.ts`).
 */
import { Schema } from "effect";
import {
  ExposureRoute,
  MAX_SERVICE_ROUTES,
  OriginSource,
  ScanLimit,
  ServiceFramework,
} from "@polaris/protocol";
import type { AstGrep } from "../../rules/patterns/native.ts";
import { serviceRoutes, type SourceFile } from "../routes/index.ts";
import { serviceOrigin } from "./origin.ts";
import { byteBudget, readCounted } from "./walk.ts";

/** The longest path or reason a route may carry back from the worker; longer ones are dropped. */
export const MAX_ROUTE_TEXT = 1_024;

export const ExtractJob = Schema.Struct({
  root: Schema.String,
  id: Schema.String,
  name: Schema.String,
  frameworks: Schema.Array(ServiceFramework),
  scripts: Schema.Record(Schema.String, Schema.String),
  dockerfile: Schema.NullOr(Schema.String),
  environment: Schema.Record(Schema.String, Schema.String),
  /** The Service's source files, relative to `root`, read by the worker itself. */
  paths: Schema.Array(Schema.String),
  /** UTF-8 bytes of source the worker may read for this Service: what's left of the scan's. */
  sourceBytes: Schema.Number,
});

export type ExtractJob = typeof ExtractJob.Type;

export const Extracted = Schema.Struct({
  routes: Schema.Array(ExposureRoute).check(Schema.isMaxLength(MAX_SERVICE_ROUTES)),
  incomplete: Schema.Array(ScanLimit),
  origin: Schema.NullOr(Schema.String),
  originSource: Schema.NullOr(OriginSource),
  sourceBytes: Schema.Number,
});

export type Extracted = typeof Extracted.Type;

const readSources = async (job: ExtractJob) => {
  const budget = byteBudget(job.sourceBytes);
  const sources: Array<SourceFile> = [];

  for (const path of job.paths) {
    const text = await readCounted(job.root, path, budget);

    if (text !== undefined) sources.push({ path, text });
  }

  return { sources, bytes: job.sourceBytes - budget.left, cut: budget.exhausted };
};

const fits = (route: ExposureRoute) =>
  route.path.length <= MAX_ROUTE_TEXT && route.reason.length <= MAX_ROUTE_TEXT;

/** The origin a job's environment and manifests give, without its code: for a Service whose read failed. */
export const originWithoutCode = (job: ExtractJob) =>
  serviceOrigin(job.name, job.environment, {
    frameworks: job.frameworks,
    scripts: job.scripts,
    sources: [],
    dockerfile: job.dockerfile ?? undefined,
  });

/** What the worker sends back is bounded: at most 500 routes, each path and reason ≤ 1,024 chars. */
export const extract = async (napi: AstGrep, job: ExtractJob): Promise<Extracted> => {
  const read = await readSources(job);
  const { sources } = read;
  const found = serviceRoutes(napi, job.id, job.frameworks, sources);
  const routes = found.routes.filter(fits);

  const incomplete: Array<ScanLimit> = [
    ...found.incomplete,
    ...(routes.length < found.routes.length && !found.incomplete.includes("routes")
      ? ["routes" as const]
      : []),
    ...(read.cut ? ["bytes" as const] : []),
  ];

  const origin = serviceOrigin(job.name, job.environment, {
    frameworks: job.frameworks,
    scripts: job.scripts,
    sources: sources.map((source) => source.text),
    dockerfile: job.dockerfile ?? undefined,
  });

  return {
    routes,
    incomplete,
    ...origin,
    sourceBytes: read.bytes,
  };
};
