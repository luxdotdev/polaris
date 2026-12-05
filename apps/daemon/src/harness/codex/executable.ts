/**
 * The binary the shared Codex app-server runs as. Codex's sandbox runs that same binary inside
 * itself (bubblewrap's seccomp step on Linux, the fs helper under Seatbelt on macOS), so a
 * read-only thread must be able to read it. See docs/adr/0055-the-reviewer-reads-only-its-checkout.md.
 */
import { readFileSync, readlinkSync } from "node:fs";
import { basename, join } from "node:path";
import { childEnv } from "../../service/childEnv.ts";
import { readAppServerState } from "./AppServer.ts";

const readOr = <A>(read: () => A, fallback: A): A => {
  try {
    return read();
  } catch {
    return fallback;
  }
};

/** How a Host's processes are read: their children, whether one is an app-server, its binary. */
interface ProcessTable {
  readonly childrenOf: (pid: number) => ReadonlyArray<number>;
  readonly isAppServer: (pid: number) => boolean;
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
  isAppServer: (pid) =>
    readOr(() => readFileSync(join(proc, String(pid), "cmdline"), "utf8"), "")
      .split("\0")
      .includes("app-server"),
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
    isAppServer: (pid) =>
      rows.some((row) => row.pid === pid && row.args.split(" ").includes("app-server")),
    // `-d txt` lists the mapped binaries; the first is the program the process runs.
    binaryOf: (pid) =>
      output(["/usr/sbin/lsof", "-nP", "-a", "-p", String(pid), "-d", "txt", "-Fn"])
        .split("\n")
        .find((line) => line.startsWith("n"))
        ?.slice(1) ?? null,
  };
};

/** Codex's own binary: `codex`, or Homebrew's `codex-<target triple>`; no launcher or shell. */
const CODEX_BINARY = /^codex(-[a-z0-9_]+-(apple-darwin|unknown-linux-(gnu|musl)))?$/;

const isCodex = (binary: string) => CODEX_BINARY.test(basename(binary));

/**
 * The Codex binary `pid` runs: its own when it is Codex, else the `app-server` child its
 * launcher started that is Codex. Anything else (a shell a thread runs) is never granted.
 */
const executableIn = (table: ProcessTable, pid: number): string | null => {
  const own = table.binaryOf(pid);

  if (own !== null && isCodex(own)) return own;

  const binaries = table
    .childrenOf(pid)
    .filter((child) => table.isAppServer(child))
    .map((child) => table.binaryOf(child));

  return binaries.find((binary): binary is string => binary !== null && isCodex(binary)) ?? null;
};

/**
 * The real path of the Codex binary `pid` runs: an npm install starts the native `codex` as a
 * child of `node`, with the same `app-server` arguments. Linux's `/proc`.
 */
export const executableOf = (pid: number, proc = "/proc"): string | null =>
  executableIn(procTable(proc), pid);

/** The same on macOS, from `ps` and `lsof`. */
export const darwinExecutableOf = (pid: number): string | null => executableIn(darwinTable(), pid);

/** The recorded app-server's binary, which Codex's sandbox runs; null off Linux and macOS. */
export const appServerExecutable = (
  stateFile: string,
  platform: NodeJS.Platform = process.platform
): string | null => {
  if (platform !== "linux" && platform !== "darwin") return null;
  const state = readAppServerState(stateFile);

  if (state === null) return null;

  return platform === "linux" ? executableOf(state.pid) : darwinExecutableOf(state.pid);
};
