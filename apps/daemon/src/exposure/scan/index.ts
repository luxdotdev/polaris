/** One scan of a checkout: its Services, each with its origin and the routes its code declares. */
import { basename, posix } from "node:path";
import type { ExposureService, ScanLimit } from "@polaris/protocol";
import { isSource } from "../routes/index.ts";
import { ENV_FILE, PRIVATE_ENV_FILE } from "../../requests/format/index.ts";
import { originWithoutCode, type ExtractJob } from "./extract.ts";
import { childExtractor, EXTRACT_DEADLINE_MS, type Extractor } from "./extractor.ts";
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
export const affectsScan = (native: string) => {
  // Watchers report native paths: on Windows, `posix.basename` would see one segment.
  const path = native.replaceAll("\\", "/");

  return (
    isSource(path) ||
    isPackageJson(path) ||
    isDockerfile(path) ||
    ENV_FILES.has(posix.basename(path))
  );
};

/** A Service's Requests variables in the chosen environment, by Service id. */
export type EnvironmentOf = (id: string) => Promise<Readonly<Record<string, string>>>;

const readAll = async (
  root: string,
  paths: ReadonlyArray<string>,
  budget: ByteBudget,
  signal: AbortSignal | undefined
) => {
  const texts = new Map<string, string>();

  for (const path of paths) {
    signal?.throwIfAborted();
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
  /** Characters of Services one snapshot keeps; past it a Service keeps no routes (`bytes`). */
  readonly snapshotChars: number;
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
  snapshotChars: 8 * MIB,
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
  budget: ByteBudget,
  signal: AbortSignal | undefined
) => {
  const dirs = new Set([...packages.keys()].map((path) => posix.dirname(path)));
  const effect = effectPackageDirs(packages);
  const found = new Set<string>();

  for (const file of files) {
    const dir = isSource(file) ? owner(dirs, file) : undefined;

    if (dir === undefined || !effect.has(dir) || found.has(dir)) continue;
    signal?.throwIfAborted();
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
  readonly snapshot: ByteBudget;
}

/** One Service's extraction within what's left of the scan's time and bytes. */
const extractIn = async (run: Run, job: ExtractJob) => {
  const left = run.endsAt - performance.now();

  if (left <= 0) return { cut: "timeout" as const, extracted: null };

  if (run.sources.left <= 0 && job.paths.length > 0)
    return { cut: "bytes" as const, extracted: null };

  const outcome = await run.extractor.extract(
    job,
    { deadlineMs: Math.min(EXTRACT_DEADLINE_MS, left) },
    run.signal
  );

  run.sources.left -= outcome.extracted?.sourceBytes ?? 0;

  return outcome;
};

/** The longest origin kept; a longer one is dropped and the Service marked `bytes`. */
export const MAX_ORIGIN_CHARS = 2_048;

const withLimit = (service: ExposureService, limit: ScanLimit): ExposureService => ({
  ...service,
  incomplete: [...new Set([...service.incomplete, limit])],
});

/** A Service as found, within the origin cap and what's left of the snapshot's allowance. */
const bounded = (service: ExposureService, left: ByteBudget): ExposureService => {
  const kept =
    (service.origin?.length ?? 0) > MAX_ORIGIN_CHARS
      ? withLimit({ ...service, origin: null, originSource: null }, "bytes")
      : service;

  const size = JSON.stringify(kept).length;

  if (size <= left.left) {
    left.left -= size;

    return kept;
  }

  left.exhausted = true;

  return withLimit({ ...kept, routes: [] }, "bytes");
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

  return bounded(
    {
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
    },
    run.snapshot
  );
};

const scans = { live: 0 };

/** Scans running now: for tests and diagnostics. */
export const runningScans = () => scans.live;

export interface Scanned {
  readonly services: ReadonlyArray<ExposureService>;
  /** The listing or a byte budget stopped early, so Services may be missing. */
  readonly listingTruncated: boolean;
}

/**
 * Every Service in the checkout at `root`, sorted by id; no probes. Listing and manifests are
 * read here; each Service's code is read and extracted by `extractor`, a child process by
 * default. Once `signal` aborts, it rejects at the next file, folder or Service, ending the child.
 */
export const scanCheckout = async (
  root: string,
  environmentOf: EnvironmentOf,
  limits: ScanLimits = SCAN_LIMITS,
  extractor: Extractor = childExtractor(),
  signal?: AbortSignal
): Promise<Scanned> => {
  scans.live += 1;

  try {
    const endsAt = performance.now() + limits.deadlineMs;
    const listing = await listFiles(root, limits, signal);
    const { files } = listing;
    const manifests = byteBudget(limits.manifestBytes);
    const packages = await readAll(root, files.filter(isPackageJson), manifests, signal);
    const dockerfiles = await readAll(root, files.filter(isDockerfile), manifests, signal);
    const detection = byteBudget(limits.detectionBytes);
    const apis = await httpApiDirs(root, files, packages, detection, signal);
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

    const run: Run = {
      extractor,
      signal,
      endsAt,
      sources: byteBudget(limits.sourceBytes),
      snapshot: byteBudget(limits.snapshotChars),
    };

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

      signal?.throwIfAborted();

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
    await extractor.close();
    scans.live -= 1;
  }
};
