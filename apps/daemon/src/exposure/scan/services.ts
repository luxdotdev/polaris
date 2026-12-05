/**
 * A checkout's Services: each `package.json` whose dependencies hold a server framework, and each
 * Dockerfile, which deploys the package beside it or, alone, a Service of its own.
 */
import { posix } from "node:path";
import { Option, Schema } from "effect";
import type { ServiceFramework, ServiceKind } from "@polaris/protocol";

/** Dependencies that make a package a Service, and the framework each means. */
const FRAMEWORK_PACKAGES: ReadonlyArray<readonly [string, ServiceFramework]> = [
  ["next", "next"],
  ["hono", "hono"],
  ["express", "express"],
  ["fastify", "fastify"],
  ["koa", "koa"],
  ["@nestjs/core", "nest"],
];

/** Effect serves HTTP only where the code builds an HttpApi; plain `effect` is a library. */
const EFFECT_PACKAGES = ["effect", "@effect/platform"];

const EFFECT_SERVER = /HttpApiBuilder\.|HttpApi\.make\(|HttpApiEndpoint\./;

const PackageJson = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  dependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  devDependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  scripts: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});

export type PackageJson = typeof PackageJson.Type;

const decodePackage = Schema.decodeUnknownOption(Schema.fromJsonString(PackageJson));

export interface ServiceCandidate {
  readonly id: string;
  readonly name: string;
  readonly kind: ServiceKind;
  readonly frameworks: ReadonlyArray<ServiceFramework>;
  readonly dockerfile: string | null;
  readonly scripts: Readonly<Record<string, string>>;
}

/** What detection reads: the text of each `package.json` and Dockerfile, by path. */
export interface Manifests {
  readonly packages: ReadonlyMap<string, string>;
  readonly dockerfiles: ReadonlyMap<string, string>;
  /** Whether any source file under a folder builds an Effect HttpApi. */
  readonly buildsHttpApi: (dir: string) => boolean;
}

export const isDockerfile = (path: string) =>
  /^(Dockerfile|.+\.Dockerfile|Dockerfile\..+)$/.test(posix.basename(path));

export const isPackageJson = (path: string) => posix.basename(path) === "package.json";

/** Whether a source text builds an Effect HttpApi server. */
export const buildsHttpApi = (text: string) => EFFECT_SERVER.test(text);

const frameworksOf = (manifest: PackageJson, dir: string, manifests: Manifests) => {
  const deps = { ...manifest.devDependencies, ...manifest.dependencies };

  const found = FRAMEWORK_PACKAGES.flatMap(([name, framework]) =>
    name in deps ? [framework] : []
  );

  if (EFFECT_PACKAGES.some((name) => name in deps) && manifests.buildsHttpApi(dir))
    found.push("effect");

  return found;
};

const kindOf = (
  frameworks: ReadonlyArray<ServiceFramework>,
  dockerfile: string | undefined
): ServiceKind => {
  if (frameworks.includes("next")) return "web";

  if (frameworks.some((framework) => framework !== "docker")) return "api";

  return dockerfile !== undefined && /^[ \t]*EXPOSE[ \t]+\d+/im.test(dockerfile) ? "api" : "worker";
};

const dirOf = (path: string) => {
  const dir = posix.dirname(path);

  return dir === "" ? "." : dir;
};

const nameOf = (id: string, manifest: PackageJson | undefined, checkoutName: string) =>
  manifest?.name?.replace(/^@[^/]+\//, "") || (id === "." ? checkoutName : posix.basename(id));

/** The Service a `package.json` declares, if its dependencies or a Dockerfile beside it make one. */
const packageService = (
  id: string,
  text: string,
  docker: ReadonlyMap<string, string>,
  manifests: Manifests,
  checkoutName: string
): ServiceCandidate | undefined => {
  const manifest = decodePackage(text);

  if (Option.isNone(manifest)) return undefined;
  const frameworks = frameworksOf(manifest.value, id, manifests);
  const dockerfile = docker.get(id);

  if (frameworks.length === 0 && dockerfile === undefined) return undefined;

  return {
    id,
    name: nameOf(id, manifest.value, checkoutName),
    kind: kindOf(
      frameworks,
      dockerfile === undefined ? undefined : manifests.dockerfiles.get(dockerfile)
    ),
    frameworks: dockerfile === undefined ? frameworks : [...frameworks, "docker"],
    dockerfile: dockerfile ?? null,
    scripts: manifest.value.scripts ?? {},
  };
};

/** Every Service in the checkout, by folder, sorted by id. */
export const detectServices = (
  manifests: Manifests,
  checkoutName: string
): ReadonlyArray<ServiceCandidate> => {
  const docker = new Map<string, string>();

  for (const path of [...manifests.dockerfiles.keys()].sort()) {
    const dir = dirOf(path);

    if (!docker.has(dir)) docker.set(dir, path);
  }

  const services = new Map<string, ServiceCandidate>();

  for (const [path, text] of manifests.packages) {
    const candidate = packageService(dirOf(path), text, docker, manifests, checkoutName);

    if (candidate !== undefined) services.set(candidate.id, candidate);
  }

  for (const [id, dockerfile] of docker)
    if (!services.has(id))
      services.set(id, {
        id,
        name: nameOf(id, undefined, checkoutName),
        kind: kindOf([], manifests.dockerfiles.get(dockerfile)),
        frameworks: ["docker"],
        dockerfile,
        scripts: {},
      });

  return [...services.values()].sort((a, b) => a.id.localeCompare(b.id));
};

/** The Service a file belongs to: the deepest Service folder that holds it, one lookup per parent. */
export const owner = (ids: ReadonlySet<string>, file: string) => {
  for (let dir = posix.dirname(file); ; dir = posix.dirname(dir)) {
    if (ids.has(dir)) return dir;

    if (dir === "." || dir === "/") return undefined;
  }
};

/** Folders whose `package.json` depends on Effect: the only ones whose code may build an HttpApi. */
export const effectPackageDirs = (packages: ReadonlyMap<string, string>) => {
  const dirs = new Set<string>();

  for (const [path, text] of packages) {
    const manifest = decodePackage(text);

    const deps = Option.isSome(manifest)
      ? { ...manifest.value.devDependencies, ...manifest.value.dependencies }
      : {};

    if (EFFECT_PACKAGES.some((name) => name in deps)) dirs.add(dirOf(path));
  }

  return dirs;
};
