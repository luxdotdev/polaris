/**
 * The binary the shared Codex app-server runs as. Codex's sandbox runs that same binary inside
 * itself (bubblewrap's seccomp step on Linux, the fs helper under Seatbelt on macOS), so a
 * read-only thread must be able to read it. See docs/adr/0055-the-reviewer-reads-only-its-checkout.md.
 */
import { readFileSync, readlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { isWithin } from "../../files/fs.ts";
import { childEnv } from "../../service/childEnv.ts";
import { launchPath, readAppServerState } from "./AppServer.ts";

const readOr = <A>(read: () => A, fallback: A): A => {
  try {
    return read();
  } catch {
    return fallback;
  }
};

/** How a Host's processes are read: children, arguments and the binary's real path. */
interface ProcessTable {
  readonly childrenOf: (pid: number) => ReadonlyArray<number>;
  readonly argvOf: (pid: number) => ReadonlyArray<string>;
  readonly binaryOf: (pid: number) => string | null;
}

/** Linux's `/proc`: children of the main thread, exact argv, and the `exe` link. */
const procTable = (proc: string): ProcessTable => ({
  childrenOf: (pid) =>
    readOr(() => readFileSync(join(proc, String(pid), "task", String(pid), "children"), "utf8"), "")
      .split(/\s+/)
      .filter((part) => part !== "")
      .map(Number)
      .filter((child) => Number.isInteger(child) && child > 0),
  argvOf: (pid) =>
    readOr(() => readFileSync(join(proc, String(pid), "cmdline"), "utf8"), "")
      .split("\0")
      .filter((part) => part !== ""),
  binaryOf: (pid) => readOr(() => readlinkSync(join(proc, String(pid), "exe")), null),
});

const output = (argv: ReadonlyArray<string>) => {
  const run = Bun.spawnSync([...argv], {
    env: childEnv(),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
  });

  return run.exitCode === 0 ? run.stdout.toString() : "";
};

/** One `ps` row: pid, parent pid, and the arguments joined by spaces. */
const PS_ROW = /^\s*(\d+)\s+(\d+)\s+(.*)$/;

/** macOS has no `/proc`: `ps` for the tree and arguments, `lsof` for the binary's real path. */
const darwinTable = (): ProcessTable => {
  const rows = output(["/bin/ps", "-A", "-o", "pid=,ppid=,args="])
    .split("\n")
    .flatMap((line) => {
      const match = PS_ROW.exec(line);

      return match === null
        ? []
        : [{ pid: Number(match[1]), ppid: Number(match[2]), args: match[3] ?? "" }];
    });

  return {
    childrenOf: (pid) => rows.filter((row) => row.ppid === pid).map((row) => row.pid),
    // `ps` joins arguments with spaces, so a path with a space never matches: nothing is granted.
    argvOf: (pid) => rows.find((row) => row.pid === pid)?.args.split(" ") ?? [],
    // `-d txt` lists the mapped binaries; the first is the program the process runs.
    binaryOf: (pid) =>
      output(["/usr/sbin/lsof", "-nP", "-a", "-p", String(pid), "-d", "txt", "-Fn"])
        .split("\n")
        .find((line) => line.startsWith("n"))
        ?.slice(1) ?? null,
  };
};

/** The runtimes an npm install's `codex` script runs under (`#!/usr/bin/env node`). */
const LAUNCHERS = new Set(["node", "nodejs", "bun"]);

/** Where an npm script's native binary may live: its package's scope (`@openai`), or the package. */
const installOf = (script: string) => {
  const pkg = dirname(dirname(script));

  return basename(dirname(pkg)).startsWith("@") ? dirname(pkg) : pkg;
};

/**
 * The Codex binary `pid` runs, checked against `expected`, the real path the Daemon started.
 * Either the process runs `expected` itself, or it is a node launcher running `expected` as its
 * script, and its `app-server` child runs a binary named `codex` inside that script's install.
 * Anything else (a shell a thread runs, a renamed copy elsewhere) is never granted.
 */
const executableIn = (table: ProcessTable, pid: number, expected: string): string | null => {
  const own = table.binaryOf(pid);

  if (own === expected) return own;

  const launcher =
    own !== null && LAUNCHERS.has(basename(own)) && table.argvOf(pid).includes(expected);

  if (!launcher) return null;
  const install = installOf(expected);

  const native = table
    .childrenOf(pid)
    .filter((child) => table.argvOf(child).includes("app-server"))
    .map((child) => table.binaryOf(child))
    .find(
      (binary): binary is string =>
        binary !== null && basename(binary) === "codex" && isWithin(install, binary)
    );

  return native ?? null;
};

/** The real path of the Codex binary `pid` runs, from Linux's `/proc`. */
export const executableOf = (pid: number, expected: string, proc = "/proc"): string | null =>
  executableIn(procTable(proc), pid, expected);

/** The same on macOS, from `ps` and `lsof`. */
export const darwinExecutableOf = (pid: number, expected: string): string | null =>
  executableIn(darwinTable(), pid, expected);

/** The recorded app-server's binary, which Codex's sandbox runs; null off Linux and macOS. */
export const appServerExecutable = (
  stateFile: string,
  platform: NodeJS.Platform = process.platform
): string | null => {
  if (platform !== "linux" && platform !== "darwin") return null;
  const state = readAppServerState(stateFile);

  if (state === null) return null;
  const expected = state.launchedBy ?? launchPath(state.codexPath);

  return platform === "linux"
    ? executableOf(state.pid, expected)
    : darwinExecutableOf(state.pid, expected);
};
