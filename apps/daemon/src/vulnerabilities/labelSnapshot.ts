import { isAbsolute } from "node:path";

export type Modes = ReadonlyMap<string, string>;

export const codePath = (path: string) =>
  !isAbsolute(path) &&
  !path.includes("\\") &&
  !path.includes("\0") &&
  path.split("/").every((part) => part !== "" && part !== "." && part !== "..");

export const regularMode = (mode: string | undefined) => mode === "100644" || mode === "100755";

export const treeModes = (tree: string): Modes => {
  const modes = new Map<string, string>();

  for (const row of tree.split("\0")) {
    const tab = row.indexOf("\t");

    if (tab < 0) continue;
    const path = row.slice(tab + 1);

    if (codePath(path)) modes.set(path, row.slice(0, 6));
  }

  return modes;
};

export const indexModes = (index: string) => {
  const modes = new Map<string, string>();
  const visible = new Set<string>();
  const flagged = new Set<string>();

  for (const row of index.split("\0")) {
    const tab = row.indexOf("\t");

    if (tab < 0) continue;
    const path = row.slice(tab + 1);

    if (!codePath(path)) continue;
    const mode = row.slice(2, 8);

    modes.set(path, row[tab - 1] === "0" ? mode : "unmerged");

    if (row.startsWith("H ") && row[tab - 1] === "0" && regularMode(mode)) visible.add(path);

    // Git diff can omit assume-unchanged (lowercase tags) and skip-worktree (S).
    if (/^[a-zS] /.test(row)) flagged.add(path);
  }

  return { modes, visible, flagged };
};

/** Check path components before collapsing `..`: it may follow a link into another directory. */
export const throughSymlink = (paths: Modes, path: string) => {
  const parts: Array<string> = [];

  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;

    if (part === ".." && parts.length > 0 && parts.at(-1) !== "..") parts.pop();
    else parts.push(part);

    if (paths.get(parts.join("/")) === "120000") return true;
  }

  return false;
};
