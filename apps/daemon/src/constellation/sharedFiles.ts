import { posix } from "node:path";
import type { Constellation } from "@polaris/protocol";
import { dependencyClosure } from "./parents.ts";

/**
 * Repo files any dependency change touches, outside every Task's declared area (ENG-276):
 * manifests, the lockfile, licence exceptions and notices.
 */
const SHARED = new Set([
  "package.json",
  "bun.lock",
  "license-exceptions.json",
  "THIRD_PARTY_NOTICES.md",
]);

/** A package root, by the monorepo's layout: the repo, or `apps/x`, `packages/x`, `extensions/x`. */
const PACKAGE_DEPTH = 2;

const literal = (glob: string) => (glob.split(/[?*[{]/, 1)[0] ?? "").replace(/\/+$/, "");

/** True when an area entry may change dependencies: it names a shared file or spans a package root. */
export const touchesDependencies = (entry: string) => {
  const path = literal(entry);
  const segments = path === "" ? [] : path.split("/");
  const last = segments.at(-1) ?? "";

  return SHARED.has(last) || (!last.includes(".") && segments.length <= PACKAGE_DEPTH);
};

/** The warning for two working Tasks whose areas may both change dependencies; null when not. */
export const sharedFilesWarning = (
  a: { readonly id: string; readonly area: ReadonlyArray<string> },
  b: { readonly id: string; readonly area: ReadonlyArray<string> }
) =>
  a.area.some(touchesDependencies) && b.area.some(touchesDependencies)
    ? `${a.id} and ${b.id} may both change dependencies: Accept's merge regenerates bun.lock and flags THIRD_PARTY_NOTICES.md as stale, but scripts/license-exceptions.json can conflict`
    : null;

const namedMergeFiles = (area: ReadonlyArray<string>) => {
  const files = new Set<string>();

  for (const entry of area) {
    if (/[?*[{]/.test(entry)) continue;
    const path = posix.normalize(entry);

    if (/^(?:README(?:\.[^/]+)?|.+\.(?:test|spec)\.[^/]+)$/i.test(posix.basename(path)))
      files.add(path);
  }

  return files;
};

const WARNING_LIMIT = 8;

/** Explicit README and test paths in the areas of Tasks that can run in parallel. */
export const planFileWarnings = ({ tasks, attempts }: Constellation): ReadonlyArray<string> => {
  const latest = new Map(attempts.map((attempt) => [attempt.taskId, attempt.state]));
  const parents = new Set(tasks.filter((task) => !task.canceled).map((task) => task.parent));

  const open = tasks
    .filter((task) => !task.canceled && !parents.has(task.id) && latest.get(task.id) !== "accepted")
    .map((task) => ({ id: task.id, files: namedMergeFiles(task.area) }))
    .filter(({ files }) => files.size > 0)
    .map((row) => ({ ...row, deps: dependencyClosure(tasks, row.id) }));

  const warnings: string[] = [];

  for (const [i, left] of open.entries())
    for (const right of open.slice(i + 1)) {
      if (left.deps.has(right.id) || right.deps.has(left.id)) continue;
      const shared = [...left.files].filter((file) => right.files.has(file));

      if (shared.length === 0) continue;

      if (warnings.length === WARNING_LIMIT) return [...warnings, "More overlaps omitted."];

      const names = shared.slice(0, WARNING_LIMIT).join(", ");

      const more =
        shared.length > WARNING_LIMIT ? ` and ${shared.length - WARNING_LIMIT} more` : "";

      warnings.push(
        `Warning: ${left.id} and ${right.id} both list ${names}${more}. Give the shared files to one Task or order the Tasks before dispatch.`
      );
    }

  return warnings;
};
