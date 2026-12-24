import type { Status } from "../../git/status.ts";

/** What removing a worktree deletes besides tracked files: git-ignored files, dependencies aside. */
export interface IgnoredFiles {
  /** The first of them, files before folders (a folder ends in `/`). */
  readonly paths: ReadonlyArray<string>;
  readonly total: number;
}

const SHOWN = 10;

/** Folders a package manager fills again from a lockfile. */
const DEPENDENCIES: ReadonlySet<string> = new Set([
  "node_modules",
  "bower_components",
  "jspm_packages",
  ".pnpm-store",
  ".yarn",
  ".venv",
  "venv",
  "Pods",
  "Carthage",
]);

const isIgnored = (entry: Status["entries"][number]) => entry.index === "!";

const isFolder = (path: string) => path.endsWith("/");

/** Changes git would lose: everything status lists except ignored files. */
export const uncommitted = (status: Status) => status.entries.filter((e) => !isIgnored(e));

export const ignoredFiles = (status: Status): IgnoredFiles => {
  const paths = status.entries
    .filter((e) => isIgnored(e) && !e.path.split("/").some((part) => DEPENDENCIES.has(part)))
    .map((e) => e.path)
    .toSorted((a, b) => Number(isFolder(a)) - Number(isFolder(b)));

  return { paths: paths.slice(0, SHOWN), total: paths.length };
};
