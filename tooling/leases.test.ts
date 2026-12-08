import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cli = join(import.meta.dir, "leases.ts");

const dirs: string[] = [];

const children: Bun.Subprocess[] = [];

afterEach(() => {
  for (const child of children.splice(0)) child.kill("SIGKILL");

  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Outside Polaris: no Host socket, and the lock directory in a fresh temp dir. */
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

  return { lock: join(dir, "polaris-heavy-lock"), run };
};

const until = async (predicate: () => boolean) => {
  for (let n = 0; n < 200 && !predicate(); n++) await Bun.sleep(10);
  expect(predicate()).toBe(true);
};

test("the command runs holding the lock and its exit code comes back; the lock is gone after", async () => {
  const { lock, run } = local();
  const child = run("heavy", "--", "sh", "-c", `test -f "${lock}/pid" && exit 7`);
  expect(await child.exited).toBe(7);
  expect(existsSync(lock)).toBe(false);
});

test("a lock left by a killed holder is taken over; a live holder's is not", async () => {
  const { lock, run } = local();
  const holder = run("heavy", "--", "sleep", "30");
  await until(() => existsSync(join(lock, "pid")));
  expect(Number(readFileSync(join(lock, "pid"), "utf8"))).toBe(holder.pid);

  const waiter = run("heavy", "--", "true");
  const reader = waiter.stderr.getReader();
  const said = new TextDecoder().decode((await reader.read()).value);
  reader.releaseLock();
  expect(said).toContain("waiting on");
  expect(waiter.exitCode).toBeNull();
  expect(Number(readFileSync(join(lock, "pid"), "utf8"))).toBe(holder.pid);

  holder.kill("SIGKILL");
  await holder.exited;
  expect(existsSync(lock)).toBe(true);
  expect(await waiter.exited).toBe(0);
  expect(existsSync(lock)).toBe(false);
});

test("an unknown lease or a missing command is a usage error", async () => {
  const { run } = local();
  const unknown = run("gpu", "--", "true");
  expect(await unknown.exited).toBe(2);
  expect(await new Response(unknown.stderr).text()).toContain("bench|smoke|heavy");
  expect(await run("heavy", "--").exited).toBe(2);
});
