import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cli = join(import.meta.dir, "leases.ts");

const dirs: string[] = [];

const children: Bun.Subprocess[] = [];

const pids: number[] = [];

afterEach(() => {
  for (const child of children.splice(0)) child.kill("SIGKILL");

  for (const pid of pids.splice(0)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  }

  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Outside Polaris: no Host socket, and the lock in a fresh temp dir. */
const local = () => {
  const dir = mkdtempSync(join(tmpdir(), "lease-"));
  dirs.push(dir);

  const env = {
    ...process.env,
    POLARIS_HOST_SOCKET: undefined,
    POLARIS_LEASE_HELD: undefined,
    POLARIS_LEASE_LOCK_DIR: dir,
  };

  const run = (...args: string[]) => {
    const child = Bun.spawn([process.execPath, cli, ...args], {
      env,
      stdout: "ignore",
      stderr: "pipe",
    });

    children.push(child);

    return child;
  };

  /** A command that records its pid, then runs until `<name>.stop` exists. */
  const holding = (name: string) =>
    run(
      "heavy",
      "--",
      "sh",
      "-c",
      `echo $$ > "${dir}/${name}.pid"; while [ ! -f "${dir}/${name}.stop" ]; do sleep 0.02; done`
    );

  const commandPid = (name: string) => {
    const pid = Number(readFileSync(join(dir, `${name}.pid`), "utf8"));
    pids.push(pid);

    return pid;
  };

  return { dir, run, holding, commandPid };
};

const until = async (predicate: () => boolean) => {
  for (let n = 0; n < 300 && !predicate(); n++) await Bun.sleep(10);
  expect(predicate()).toBe(true);
};

/** Polls `predicate` for `ms`, failing as soon as it turns true. */
const staysFalse = async (predicate: () => boolean, ms: number) => {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(10))
    expect(predicate()).toBe(false);
};

const saysWaiting = async (child: Bun.Subprocess<"ignore", "ignore", "pipe">) => {
  const reader = child.stderr.getReader();
  const said = new TextDecoder().decode((await reader.read()).value);
  reader.releaseLock();
  expect(said).toContain("waiting on");
};

test("the command's exit code comes back and the next run gets the lock", async () => {
  const { run } = local();
  expect(await run("heavy", "--", "sh", "-c", "exit 7").exited).toBe(7);
  expect(await run("heavy", "--", "true").exited).toBe(0);
});

test("a killed wrapper's command keeps the lock until it exits", async () => {
  const { dir, run, holding, commandPid } = local();
  const holder = holding("first");
  await until(() => existsSync(join(dir, "first.pid")));
  commandPid("first");
  holder.kill("SIGKILL");
  await holder.exited;

  const waiter = run("heavy", "--", "touch", join(dir, "second.ran"));
  await saysWaiting(waiter);
  await staysFalse(() => existsSync(join(dir, "second.ran")), 1500);

  writeFileSync(join(dir, "first.stop"), "");
  expect(await waiter.exited).toBe(0);
  expect(existsSync(join(dir, "second.ran"))).toBe(true);
});

test("when the holder and its command are killed, contenders take the lock one at a time", async () => {
  const { dir, run, holding, commandPid } = local();
  const holder = holding("first");
  await until(() => existsSync(join(dir, "first.pid")));
  const firstPid = commandPid("first");

  // Each fails if another is inside: mkdir is the overlap check.
  const inside = join(dir, "inside");

  const contenders = Array.from({ length: 6 }, () =>
    run("heavy", "--", "sh", "-c", `mkdir "${inside}" || exit 9; sleep 0.1; rmdir "${inside}"`)
  );

  await Promise.all(contenders.map(saysWaiting));
  process.kill(firstPid, "SIGKILL");
  holder.kill("SIGKILL");
  expect(await Promise.all(contenders.map((child) => child.exited))).toEqual([0, 0, 0, 0, 0, 0]);
}, 15_000);

test("an unknown lease or a missing command is a usage error", async () => {
  const { run } = local();
  const unknown = run("gpu", "--", "true");
  expect(await unknown.exited).toBe(2);
  expect(await new Response(unknown.stderr).text()).toContain("bench|smoke|heavy");
  expect(await run("heavy", "--").exited).toBe(2);
});

test("a symlink at the lock path is refused, never followed", async () => {
  const { dir, run } = local();
  const victim = join(dir, "victim");
  writeFileSync(victim, "keep");
  symlinkSync(victim, join(dir, "polaris-heavy.lock"));
  expect(await run("heavy", "--", "true").exited).not.toBe(0);
  expect(readFileSync(victim, "utf8")).toBe("keep");
});
