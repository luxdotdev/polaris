import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Schema } from "effect";

const ROOT = join(import.meta.dir, "../..");

const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

const decodeManifest = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ dependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)) })
  )
);

/** The workspace packages `folder` needs at run time, through any others, as folders. */
const packagesOf = (folder: string, found = new Set<string>()): ReadonlySet<string> => {
  const { dependencies = {} } = decodeManifest(read(`${folder}/package.json`));

  for (const [name, version] of Object.entries(dependencies)) {
    const dependency = name.replace("@polaris/", "packages/");

    if (!version.startsWith("workspace:") || found.has(dependency)) continue;
    expect(existsSync(join(ROOT, dependency))).toBe(true);
    found.add(dependency);
    packagesOf(dependency, found);
  }

  return found;
};

// No PR check builds these images: one that leaves a package out fails only when it deploys.
test.each(["accounts", "gateway"])("the %s image has every workspace package it bundles", (app) => {
  const copied = read(`apps/${app}/Dockerfile`).split("\n");
  const allowed = read(`apps/${app}/Dockerfile.dockerignore`).split("\n");

  const missing = [...packagesOf(`apps/${app}`)].filter(
    (folder) =>
      ![folder, `${folder}/src`].some(
        (path) => copied.includes(`COPY ${path} ${path}`) && allowed.includes(`!${path}`)
      )
  );

  expect(missing).toEqual([]);
});
