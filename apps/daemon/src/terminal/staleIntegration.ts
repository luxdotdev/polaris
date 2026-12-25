import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  unlinkSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { isRunning } from "../platform/processes.ts";
import { integrationScripts } from "./integrationScripts.ts";

const FOLDER = /^shell-integration-([0-9a-f]{64})$/;

const HISTORY = /^\.zsh_(?:history|sessions)/;

/** Files a shell or an interrupted start leaves, which nothing reads again. */
const LEFTOVER = /^(?:nonce-[0-9a-f-]+|\.zcompdump.*|.+\.[0-9a-f-]{36}\.part)$/;

/** The scripts each Daemon version wrote, in the order its folder's hash covers them. */
const SCRIPT_SETS: ReadonlyArray<ReadonlyArray<string>> = [
  Object.keys(integrationScripts),
  [".zshenv", "bash-rc", "fish-init"],
  [".zshenv", ".zprofile", ".zshrc", ".zlogin", "zsh-hooks", "bash-rc", "fish-init"],
];

const isOwn = (path: string, kinds: "folder" | "file" | "either") => {
  const info = lstatSync(path);
  const folder = kinds !== "file" && info.isDirectory();
  const file = kinds !== "folder" && info.isFile();

  return (folder || file) && info.uid === process.getuid?.();
};

const freeName = (path: string) => {
  let free = path;

  for (let n = 2; existsSync(free); n++) free = `${path}-${n}`;

  return free;
};

const moveHistory = (folder: string, hash: string): Array<string> => {
  const target = join(dirname(folder), "recovered-shell-history");
  const moved: Array<string> = [];

  for (const name of readdirSync(folder)) {
    if (!HISTORY.test(name) || !isOwn(join(folder, name), "either")) continue;
    mkdirSync(target, { recursive: true, mode: 0o700 });

    if (!isOwn(target, "folder")) break;
    const to = freeName(join(target, `${name.slice(1)}-${hash.slice(0, 12)}`));
    renameSync(join(folder, name), to);
    moved.push(to);
  }

  return moved;
};

/** True when the folder holds only what a Daemon wrote there, unchanged since, and leftovers. */
const isUntouched = (folder: string, hash: string, names: ReadonlyArray<string>) => {
  if (!names.every((name) => isOwn(join(folder, name), "file"))) return false;
  const scripts = names.filter((name) => !LEFTOVER.test(name));

  return SCRIPT_SETS.some((set) => {
    if (set.length !== scripts.length || !set.every((name) => scripts.includes(name))) return false;
    const read = set.map((name) => [name, readFileSync(join(folder, name), "utf8")]);
    const written = JSON.stringify(Object.fromEntries(read));

    return createHash("sha256").update(written).digest("hex") === hash;
  });
};

/** Moves the folder's history out, or removes the folder at a start that finds no history in it. */
const retire = (folder: string, hash: string): ReadonlyArray<string> => {
  if (!isOwn(folder, "folder")) return [];
  const moved = moveHistory(folder, hash);

  if (moved.length > 0) return moved;
  const names = readdirSync(folder);

  if (!isUntouched(folder, hash, names)) return [];

  for (const name of names) unlinkSync(join(folder, name));
  // Not recursive: a file a shell writes meanwhile keeps the folder.
  rmdirSync(folder);

  return [];
};

const namesIn = (folder: string) => {
  try {
    return readdirSync(folder);
  } catch {
    return [];
  }
};

/**
 * Clears the Shell Integration folders earlier Daemon versions left beside `current`, and answers
 * where it moved any zsh history found in them (V-157). Does nothing while a recorded shell still
 * runs: it may be starting from an older folder, or save its history there when it exits.
 */
export const retireStaleIntegration = (
  current: string | null,
  recorded: ReadonlyArray<{ readonly pid: number }>
): ReadonlyArray<string> => {
  if (current === null || recorded.some((shell) => isRunning(shell.pid))) return [];
  const root = dirname(current);
  const moved: Array<string> = [];

  for (const name of namesIn(root)) {
    const hash = FOLDER.exec(name)?.[1];

    if (hash === undefined || name === basename(current)) continue;

    try {
      moved.push(...retire(join(root, name), hash));
    } catch {
      // A folder that can't be read or cleared stays as it is.
    }
  }

  return moved;
};
