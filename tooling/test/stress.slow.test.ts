import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";

const STRESS = join(import.meta.dir, "stress.ts");

const start = (cwd: string, ...args: Array<string>) =>
  Bun.spawn([process.execPath, STRESS, "./sample.test.ts", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });

const fixture = (body: string) => {
  const dir = mkdtempSync(join(tmpdir(), "stress-fixture-"));

  writeFileSync(join(dir, "sample.test.ts"), body);

  return dir;
};

test("reports per-test outcomes from fresh runs and fails if any run fails", async () => {
  const dir = fixture(`
import { expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
test("stable", () => {});
test("flaky", () => {
  const ran = existsSync("ran");
  writeFileSync("ran", "");
  expect(ran).toBe(false);
});
`);

  const child = start(dir, "--runs", "3");

  try {
    const [code, output, errors] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);

    expect(code).toBe(1);
    expect(output).toContain("./sample.test.ts: 1/3 runs passed");
    expect(output).toContain("3 pass, 0 fail, 0 skip, 0 todo — stable");
    expect(output).toContain("1 pass, 2 fail, 0 skip, 0 todo — flaky");
    expect(errors).toContain("./sample.test.ts (2/3) exited 1");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const directChildren = (parent: number) => {
  const ps = Bun.spawnSync(["ps", "-A", "-o", "pid=,ppid="]);

  expect(ps.exitCode).toBe(0);

  return ps.stdout
    .toString()
    .trim()
    .split("\n")
    .flatMap((line) => {
      const [pid, ppid] = line.trim().split(/\s+/).map(Number);

      return pid && ppid === parent ? [pid] : [];
    });
};

/** What a surviving process is, so a failure says more than its pid. */
const describeProcess = (pid: number) => {
  const ps = Bun.spawnSync(["ps", "-o", "ppid=,pgid=,stat=,command=", "-p", String(pid)]);

  return `${pid}: ${ps.stdout.toString().trim()}`;
};

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);

    return true;
  } catch {
    return false;
  }
};

// POSIX signal delivery and process-table inspection; Windows does not support sending SIGINT by PID.
test.skipIf(process.platform === "win32")(
  "SIGINT stops the test and every CPU load process",
  async () => {
    const dir = fixture(`
import { test } from "bun:test";
import { renameSync, writeFileSync } from "node:fs";
test("hangs", () => {
  writeFileSync("test.pid.tmp", String(process.pid));
  renameSync("test.pid.tmp", "test.pid");
  return new Promise(() => {});
}, 120_000);
`);

    const child = start(dir, "--load");
    const marker = join(dir, "test.pid");

    try {
      for (let tries = 0; tries < 200 && !existsSync(marker); tries++) await Bun.sleep(50);
      const pids = [...directChildren(child.pid), Number(readFileSync(marker, "utf8"))];

      expect(pids).toHaveLength(availableParallelism() + 2);
      expect(pids.every(alive)).toBe(true);
      child.kill("SIGINT");
      expect(await child.exited).toBe(130);

      // A killed orphan stays visible until init reaps it, which a loaded machine can delay.
      for (let tries = 0; tries < 200 && pids.some(alive); tries++) await Bun.sleep(50);
      expect(pids.flatMap((pid) => (alive(pid) ? [describeProcess(pid)] : []))).toEqual([]);
    } finally {
      child.kill("SIGTERM");
      await child.exited;
      rmSync(dir, { recursive: true, force: true });
    }
  },
  40_000
);
