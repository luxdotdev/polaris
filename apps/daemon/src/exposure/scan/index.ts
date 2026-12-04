/** One scan of a checkout: its Services, each with its origin and the routes its code declares. */
import { basename, posix } from "node:path";
import type { ExposureService, ScanLimit } from "@polaris/protocol";
import { isSource } from "../routes/index.ts";
import { ENV_FILE, PRIVATE_ENV_FILE } from "../../requests/format/index.ts";
import { originWithoutCode, type ExtractJob } from "./extract.ts";
import { workerExtractor, type Extractor } from "./extractor.ts";
import { originVariable } from "./origin.ts";
import {
  buildsHttpApi,
  detectServices,
  isDockerfile,
  isPackageJson,
  owner,
  type ServiceCandidate,
} from "./services.ts";
import { listFiles, MAX_SCANNED_ENTRIES, MAX_SCANNED_FILES, readText } from "./walk.ts";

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

const readAll = async (root: string, paths: ReadonlyArray<string>) => {
  const texts = new Map<string, string>();

  for (const path of paths) {
    const text = await readText(root, path);

    if (text !== undefined) texts.set(path, text);
  }

  return texts;
};

/** How far one scan reads: files listed in the checkout, and source files per Service. */
export interface ScanLimits {
  readonly files: number;
  readonly entries: number;
  readonly sources: number;
}

export const SCAN_LIMITS: ScanLimits = {
  files: MAX_SCANNED_FILES,
  entries: MAX_SCANNED_ENTRIES,
  sources: MAX_SERVICE_SOURCES,
};

/** Source file paths grouped by the Service that holds them (the deepest Service folder). */
const sourcesByService = (
  files: ReadonlyArray<string>,
  ids: ReadonlyArray<string>,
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

/** Package folders: the folders of every `package.json`, for scoping Effect's HttpApi check. */
const httpApiDirs = async (root: string, files: ReadonlyArray<string>) => {
  const dirs = files.flatMap((path) =>
    isPackageJson(path) ? [path.replace(/\/?package\.json$/, "") || "."] : []
  );

  const found = new Set<string>();

  for (const file of files) {
    if (!isSource(file)) continue;
    const dir = owner(dirs, file);

    if (dir === undefined || found.has(dir)) continue;
    const text = await readText(root, file);

    if (text !== undefined && buildsHttpApi(text)) found.add(dir);
  }

  return found;
};

const toService = async (
  extractor: Extractor,
  job: ExtractJob,
  candidate: ServiceCandidate,
  limited: ReadonlyArray<ScanLimit>
): Promise<ExposureService> => {
  const outcome = await extractor.extract(job);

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
    incomplete: [...found.incomplete, ...limited],
    probedAt: null,
  };
};

export interface Scanned {
  readonly services: ReadonlyArray<ExposureService>;
  /** The listing stopped at `limits.files`, so Services past it may be missing. */
  readonly listingTruncated: boolean;
}

/**
 * Every Service in the checkout at `root`, sorted by id; no probes. Listing and manifests are
 * read here; each Service's code is read and extracted by `extractor`, a worker by default.
 */
export const scanCheckout = async (
  root: string,
  environmentOf: EnvironmentOf,
  limits: ScanLimits = SCAN_LIMITS,
  extractor: Extractor = workerExtractor()
): Promise<Scanned> => {
  try {
    const { files, truncated } = await listFiles(root, limits);
    const packages = await readAll(root, files.filter(isPackageJson));
    const dockerfiles = await readAll(root, files.filter(isDockerfile));
    const apis = await httpApiDirs(root, files);

    const candidates = detectServices(
      { packages, dockerfiles, buildsHttpApi: (dir) => apis.has(dir) },
      basename(root)
    );

    const cut = new Set<string>();

    const paths = sourcesByService(
      files,
      candidates.map((candidate) => candidate.id),
      limits.sources,
      cut
    );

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
      };

      services.push(
        await toService(extractor, job, candidate, [
          ...(cut.has(candidate.id) ? ["sources" as const] : []),
          ...(truncated ? ["listing" as const] : []),
        ])
      );
    }

    return { services, listingTruncated: truncated };
  } finally {
    extractor.close();
  }
};
