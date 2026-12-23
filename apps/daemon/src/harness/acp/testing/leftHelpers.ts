/**
 * Test helpers: shell scripts a fake tool runs to leave a long-running helper behind on macOS,
 * the helpers' pids, and the cleanup that kills survivors. Not used at runtime.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { processStatus } from "../../../platform/processTable.ts";
import { newTempDir, removeTempDir } from "../../../platform/tempDir.testing.ts";

/** B: a setsid'd sleep; B3: a shell in its own session backgrounds sleep and exits; B4: a daemonized loop. */
export const HELPER_ESCAPES = ["B", "B3", "B4"] as const;

export type HelperEscape = (typeof HELPER_ESCAPES)[number];

/** Why these tests skip off macOS: Linux and Windows retire helpers through their own reapers. */
export const MACOS_ONLY = "macOS only, ADR 0129";

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

// Each helper appends its own pid after leaving the caller's session, with stdio on /dev/null.
const PERL = {
  B: `POSIX::setsid(); open F, ">>", $ARGV[0]; print F "$$\\n"; close F; exec "/bin/sleep", "300"`,
  B3: `POSIX::setsid(); exec "/bin/sh", "-c", q{/bin/sleep 300 & echo $! >> "$0"}, $ARGV[0]`,
  B4: `exit if fork; POSIX::setsid(); exit if fork; exec "/bin/sh", "-c", q{echo $$ >> "$0"; while :; do /bin/sleep 1; done}, $ARGV[0]`,
} satisfies Record<HelperEscape, string>;

/**
 * A `/bin/sh` script that leaves a `escape` helper behind, appending its pid to `pidFile`.
 * The script returns once the helper has recorded its pid, or after about 3 s.
 */
export const helperScript = (escape: HelperEscape, pidFile: string): string => {
  const file = quote(pidFile);
  const lines = `$( [ -f ${file} ] && /usr/bin/wc -l < ${file} || echo 0 )`;
  const perl = `/usr/bin/perl -MPOSIX -e ${quote(PERL[escape])} ${file} </dev/null >/dev/null 2>&1`;

  return [
    `before=${lines}`,
    escape === "B" ? `${perl} &` : perl,
    `i=0; while [ ${lines} -le "$before" ] && [ $i -lt 1500 ]; do /bin/sleep 0.01; i=$((i + 1)); done`,
  ].join("\n");
};

/** The helper pids appended to `pidFile`, in order. */
export const helperPids = (pidFile: string): ReadonlyArray<number> =>
  existsSync(pidFile)
    ? readFileSync(pidFile, "utf8")
        .split("\n")
        .filter((line) => /^\d+$/.test(line))
        .map(Number)
    : [];

/** Waits for the first `count` helpers to record their pids. */
export const awaitHelpers = async (pidFile: string, count = 1): Promise<ReadonlyArray<number>> => {
  const deadline = performance.now() + 15_000;

  while (helperPids(pidFile).length < count && performance.now() < deadline) await Bun.sleep(10);
  const pids = helperPids(pidFile);

  if (pids.length < count) throw new Error(`only ${pids.length} of ${count} helpers started`);

  return pids;
};

/** A killed helper can briefly be a zombie under launchd; it can no longer do work. */
export const helperAlive = (pid: number): boolean => processStatus(pid)?.dead === false;

const pidDirs: Array<string> = [];

/** A file helpers append their pids to; it outlives shared temp dirs until `killHelpers`. */
export const helperPidFile = (): string => {
  const dir = newTempDir("polaris-helpers-");
  pidDirs.push(dir);

  return join(dir, "pids");
};

const killTarget = (target: number): void => {
  try {
    process.kill(target, "SIGKILL");
  } catch {
    // Already gone.
  }
};

/** Kills every recorded helper and its own process group (never this test's group). */
export const killHelpers = (): void => {
  const own = processStatus(process.pid)?.group;
  const dirs = pidDirs.splice(0);

  for (const pid of dirs.flatMap((dir) => helperPids(join(dir, "pids")))) {
    if (!Number.isInteger(pid) || pid <= 0) continue;
    killTarget(pid);
    const group = processStatus(pid)?.group;

    if (group !== undefined && group > 1 && group !== own) killTarget(-group);
  }

  for (const dir of dirs) removeTempDir(dir);
};
