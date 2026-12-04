/** One scan of a checkout: its Services, each with its origin and the routes its code declares. */
import { basename, posix } from "node:path";
import type { ExposureService, ScanLimit } from "@polaris/protocol";
import { isSource } from "../routes/index.ts";
import { ENV_FILE, PRIVATE_ENV_FILE } from "../../requests/format/index.ts";
import { originWithoutCode, type ExtractJob } from "./extract.ts";
import { EXTRACT_DEADLINE_MS, workerExtractor, type Extractor } from "./extractor.ts";
import { originVariable } from "./origin.ts";
import {
  buildsHttpApi,
  detectServices,
  effectPackageDirs,
  isDockerfile,
  isPackageJson,
  owner,
  type ServiceCandidate,
} from "./services.ts";
import {
  byteBudget,
  listFiles,
  MAX_SCANNED_ENTRIES,
  MAX_SCANNED_FILES,
  readCounted,
  type ByteBudget,
} from "./walk.ts";

export { originVariable } from "./origin.ts";

/** The most source files read for one Service. */
export const MAX_SERVICE_SOURCES = 4_000;

const ENV_FILES = new Set([ENV_FILE, PRIVATE_ENV_FILE]);

/** Whether a change to `path` can change a scan: code, manifests, Dockerfiles and env files. */
export const affectsScan = (path: string) =>
  isSource(path) ||
  isPackageJson(path) ||
  isDockerfile(path) ||
  ENV_FILES.has(posix.basename(path));

/** A Service's Requests variables in the chosen environment, by Service id. */
export type EnvironmentOf = (id: string) => Promise<Readonly<Record<string, string>>>;

const readAll = async (root: string, paths: ReadonlyArray<string>, budget: ByteBudget) => {
  const texts = new Map<string, string>();

  for (const path of paths) {
    const text = await readCounted(root, path, budget);

    if (text !== undefined) texts.set(path, text);
  }

  return texts;
};

/**
 * How far one scan reads: files listed, source files per Service, UTF-8 bytes of manifests kept,
 * of code read for Effect detection, and of code read across all Services, and its time.
 */
export interface ScanLimits {
  readonly files: number;
  readonly entries: number;
  readonly sources: number;
  readonly manifestBytes: number;
  readonly detectionBytes: number;
  readonly sourceBytes: number;
  readonly deadlineMs: number;
}

const MIB = 1024 * 1024;

export const SCAN_LIMITS: ScanLimits = {
  files: MAX_SCANNED_FILES,
  entries: MAX_SCANNED_ENTRIES,
  sources: MAX_SERVICE_SOURCES,
  manifestBytes: 8 * MIB,
  detectionBytes: 16 * MIB,
  sourceBytes: 32 * MIB,
  deadlineMs: 60_000,
};

/** Source file paths grouped by the Service that holds them (the deepest Service folder). */
const sourcesByService = (
  files: ReadonlyArray<string>,
  ids: ReadonlySet<string>,
  limit: number,
  cut: Set<string>
) => {
  const grouped = new Map<string, Array<string>>();

  for (const file of files) {
    const id = isSource(file) ? owner(ids, file) : undefined;

    if (id === undefined) continue;
    const list = grouped.get(id) ?? [];

    if (list.length < limit) list.push(file);
    else cut.add(id);
    grouped.set(id, list);
  }

  return grouped;
};

/** Effect packages whose code builds an HttpApi; each file is read, tested and let go. */
const httpApiDirs = async (
  root: string,
  files: ReadonlyArray<string>,
  packages: ReadonlyMap<string, string>,
  budget: ByteBudget
) => {
  const dirs = new Set([...packages.keys()].map((path) => posix.dirname(path)));
  const effect = effectPackageDirs(packages);
  const found = new Set<string>();

  for (const file of files) {
    const dir = isSource(file) ? owner(dirs, file) : undefined;

    if (dir === undefined || !effect.has(dir) || found.has(dir)) continue;
    const text = await readCounted(root, file, budget);

    if (text !== undefined && buildsHttpApi(text)) found.add(dir);
  }

  return found;
};

interface Run {
  readonly extractor: Extractor;
  readonly signal: AbortSignal | undefined;
  readonly endsAt: number;
  readonly sources: ByteBudget;
}

/** One Service's extraction within what's left of the scan's time and bytes. */
const extractIn = async (run: Run, job: ExtractJob) => {
  const left = run.endsAt - performance.now();

  if (left <= 0) return { cut: "timeout" as const, extracted: null };

  if (run.sources.left <= 0 && job.paths.length > 0)
    return { cut: "bytes" as const, extracted: null };

  const outcome = await run.extractor.extract(job, Math.min(EXTRACT_DEADLINE_MS, left), run.signal);

  run.sources.left -= outcome.extracted?.sourceBytes ?? 0;

  return outcome;
};

const toService = async (
  run: Run,
  job: ExtractJob,
  candidate: ServiceCandidate,
  limited: ReadonlyArray<ScanLimit>
): Promise<ExposureService> => {
  const outcome = await extractIn(run, { ...job, sourceBytes: run.sources.left });

  const found = outcome.extracted ?? {
    routes: [],
    incomplete: outcome.cut === null ? [] : [outcome.cut],
    ...originWithoutCode(job),
  };

  return {
    id: candidate.id,
    name: candidate.name,
    kind: candidate.kind,
    frameworks: candidate.frameworks,
    dockerfile: candidate.dockerfile,
    originVariable: originVariable(candidate.name),
    origin: found.origin,
    originSource: found.originSource,
    routes: found.routes,
    incomplete: [...new Set([...found.incomplete, ...limited])],
    probedAt: null,
  };
};

export interface Scanned {
  readonly services: ReadonlyArray<ExposureService>;
  /** The listing or a byte budget stopped early, so Services may be missing. */
  readonly listingTruncated: boolean;
}

/**
 * Every Service in the checkout at `root`, sorted by id; no probes. Listing and manifests are
 * read here; each Service's code is read and extracted by `extractor`, a worker by default.
 * Rejects with the signal's reason once it aborts, ending the running worker.
 */
export const scanCheckout = async (
  root: string,
  environmentOf: EnvironmentOf,
  limits: ScanLimits = SCAN_LIMITS,
  extractor: Extractor = workerExtractor(),
  signal?: AbortSignal
): Promise<Scanned> => {
  try {
    const endsAt = performance.now() + limits.deadlineMs;
    const listing = await listFiles(root, limits);
    const { files } = listing;
    const manifests = byteBudget(limits.manifestBytes);
    const packages = await readAll(root, files.filter(isPackageJson), manifests);
    const dockerfiles = await readAll(root, files.filter(isDockerfile), manifests);
    signal?.throwIfAborted();
    const detection = byteBudget(limits.detectionBytes);
    const apis = await httpApiDirs(root, files, packages, detection);
    signal?.throwIfAborted();
    const truncated = listing.truncated || manifests.exhausted || detection.exhausted;

    const candidates = detectServices(
      { packages, dockerfiles, buildsHttpApi: (dir) => apis.has(dir) },
      basename(root)
    );

    const cut = new Set<string>();

    const paths = sourcesByService(
      files,
      new Set(candidates.map((candidate) => candidate.id)),
      limits.sources,
      cut
    );

    const run: Run = { extractor, signal, endsAt, sources: byteBudget(limits.sourceBytes) };
    const services: Array<ExposureService> = [];

    for (const candidate of candidates) {
      const job: ExtractJob = {
        root,
        id: candidate.id,
        name: candidate.name,
        frameworks: candidate.frameworks,
        scripts: candidate.scripts,
        dockerfile:
          candidate.dockerfile === null ? null : (dockerfiles.get(candidate.dockerfile) ?? null),
        environment: await environmentOf(candidate.id),
        paths: paths.get(candidate.id) ?? [],
        sourceBytes: 0,
      };

      services.push(
        await toService(run, job, candidate, [
          ...(cut.has(candidate.id) ? ["sources" as const] : []),
          ...(listing.truncated ? ["listing" as const] : []),
          ...(manifests.exhausted || detection.exhausted ? ["bytes" as const] : []),
        ])
      );
    }

    return { services, listingTruncated: truncated };
  } finally {
    extractor.close();
  }
};
