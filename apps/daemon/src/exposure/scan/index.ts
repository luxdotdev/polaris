/** One scan of a checkout: its Services, each with its origin and the routes its code declares. */
import { basename } from "node:path";
import type { ExposureService } from "@polaris/protocol";
import type { AstGrep } from "../../rules/patterns/native.ts";
import { isSource, serviceRoutes, type SourceFile } from "../routes/index.ts";
import { configuredOrigins, serviceOrigin, SERVICES_CONFIG } from "./origin.ts";
import {
  buildsHttpApi,
  detectServices,
  isDockerfile,
  isPackageJson,
  owner,
  type ServiceCandidate,
} from "./services.ts";
import { listFiles, readText } from "./walk.ts";

export { SERVICES_CONFIG } from "./origin.ts";

/** The most source files read for one Service. */
export const MAX_SERVICE_SOURCES = 4_000;

/** Whether a change to `path` can change a scan: code, manifests, Dockerfiles and the config. */
export const affectsScan = (path: string) =>
  isSource(path) || isPackageJson(path) || isDockerfile(path) || path.endsWith(SERVICES_CONFIG);

const readAll = async (root: string, paths: ReadonlyArray<string>) => {
  const texts = new Map<string, string>();

  for (const path of paths) {
    const text = await readText(root, path);

    if (text !== undefined) texts.set(path, text);
  }

  return texts;
};

/** Source files grouped by the Service that holds them (the deepest Service folder). */
const sourcesByService = async (
  root: string,
  files: ReadonlyArray<string>,
  ids: ReadonlyArray<string>
) => {
  const grouped = new Map<string, Array<string>>();

  for (const file of files) {
    const id = isSource(file) ? owner(ids, file) : undefined;

    if (id === undefined) continue;
    const list = grouped.get(id) ?? [];

    if (list.length < MAX_SERVICE_SOURCES) list.push(file);
    grouped.set(id, list);
  }

  const sources = new Map<string, ReadonlyArray<SourceFile>>();

  for (const [id, paths] of grouped) {
    const texts = await readAll(root, paths);
    sources.set(
      id,
      [...texts].map(([path, text]) => ({ path, text }))
    );
  }

  return sources;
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

const toService = (
  napi: AstGrep,
  candidate: ServiceCandidate,
  sources: ReadonlyArray<SourceFile>,
  configured: ReadonlyMap<string, string>,
  dockerfile: string | undefined
): ExposureService => {
  const { routes, truncated } = serviceRoutes(napi, candidate.id, candidate.frameworks, sources);

  return {
    id: candidate.id,
    name: candidate.name,
    kind: candidate.kind,
    frameworks: candidate.frameworks,
    dockerfile: candidate.dockerfile,
    ...serviceOrigin(candidate.id, configured, {
      frameworks: candidate.frameworks,
      scripts: candidate.scripts,
      sources: sources.map((source) => source.text),
      dockerfile,
    }),
    routes,
    truncated,
    probedAt: null,
  };
};

/** Every Service in the checkout at `root`, sorted by id; no probes. */
export const scanCheckout = async (
  napi: AstGrep,
  root: string
): Promise<ReadonlyArray<ExposureService>> => {
  const { files } = await listFiles(root);
  const packages = await readAll(root, files.filter(isPackageJson));
  const dockerfiles = await readAll(root, files.filter(isDockerfile));
  const apis = await httpApiDirs(root, files);

  const candidates = detectServices(
    { packages, dockerfiles, buildsHttpApi: (dir) => apis.has(dir) },
    basename(root)
  );

  const sources = await sourcesByService(
    root,
    files,
    candidates.map((candidate) => candidate.id)
  );

  const configured = configuredOrigins(await readText(root, SERVICES_CONFIG));

  return candidates.map((candidate) =>
    toService(
      napi,
      candidate,
      sources.get(candidate.id) ?? [],
      configured,
      candidate.dockerfile === null ? undefined : dockerfiles.get(candidate.dockerfile)
    )
  );
};
