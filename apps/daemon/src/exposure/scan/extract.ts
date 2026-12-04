/**
 * One Service's routes and origin from its source files: the part of a scan that runs
 * repository code through parsers and patterns, so it runs in the scan worker (`worker.ts`).
 */
import { Schema } from "effect";
import { ExposureRoute, OriginSource, ScanLimit, ServiceFramework } from "@polaris/protocol";
import type { AstGrep } from "../../rules/patterns/native.ts";
import { serviceRoutes, type SourceFile } from "../routes/index.ts";
import { serviceOrigin } from "./origin.ts";
import { readText } from "./walk.ts";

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
});

export type ExtractJob = typeof ExtractJob.Type;

export const Extracted = Schema.Struct({
  routes: Schema.Array(ExposureRoute),
  incomplete: Schema.Array(ScanLimit),
  origin: Schema.NullOr(Schema.String),
  originSource: Schema.NullOr(OriginSource),
});

export type Extracted = typeof Extracted.Type;

const readSources = async (root: string, paths: ReadonlyArray<string>) => {
  const sources: Array<SourceFile> = [];

  for (const path of paths) {
    const text = await readText(root, path);

    if (text !== undefined) sources.push({ path, text });
  }

  return sources;
};

/** The origin a job's environment and manifests give, without its code: for a Service whose read failed. */
export const originWithoutCode = (job: ExtractJob) =>
  serviceOrigin(job.name, job.environment, {
    frameworks: job.frameworks,
    scripts: job.scripts,
    sources: [],
    dockerfile: job.dockerfile ?? undefined,
  });

export const extract = async (napi: AstGrep, job: ExtractJob): Promise<Extracted> => {
  const sources = await readSources(job.root, job.paths);
  const { routes, incomplete } = serviceRoutes(napi, job.id, job.frameworks, sources);

  const origin = serviceOrigin(job.name, job.environment, {
    frameworks: job.frameworks,
    scripts: job.scripts,
    sources: sources.map((source) => source.text),
    dockerfile: job.dockerfile ?? undefined,
  });

  return { routes, incomplete, ...origin };
};
