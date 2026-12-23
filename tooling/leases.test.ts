import { afterEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { LocalLeaseRefused, takeWindowsLock, type WindowsLocks } from "./leases.ts";

const cli = join(import.meta.dir, "leases.ts");

const windows = process.platform === "win32";

/** For what only a flock or a POSIX shell can show; the rest runs on Windows too. */
const posix = test.skipIf(windows);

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
const local = (socket?: string) => {
  const dir = mkdtempSync(join(tmpdir(), "lease-"));
  dirs.push(dir);

  const env = {
    ...process.env,
    POLARIS_HOST_SOCKET: socket,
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
      `echo $$ > "${dir}/${name}.pid.tmp"; mv "${dir}/${name}.pid.tmp" "${dir}/${name}.pid"; while [ ! -f "${dir}/${name}.stop" ]; do sleep 0.02; done`
    );

  /** Waits for the pid `holding` records, whole because the shell renames it into place. */
  const commandPid = async (name: string) => {
    const file = join(dir, `${name}.pid`);
    await until(() => existsSync(file), `${name}'s command to record its pid`);
    const pid = Number(readFileSync(file, "utf8"));

    // kill(0) would end this test run's own process group.
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error(`${file} holds no pid`);
    pids.push(pid);

    return pid;
  };

  return { dir, env, run, holding, commandPid };
};

/** Returns as soon as `predicate` holds; 10 s is only a hang guard. */
const until = async (predicate: () => boolean, what: string) => {
  for (const end = Date.now() + 10_000; !predicate(); await Bun.sleep(10))
    if (Date.now() > end) throw new Error(`gave up waiting for ${what}`);
};

const saysWaiting = async (child: Bun.Subprocess<"ignore", "ignore", "pipe">) => {
  const reader = child.stderr.getReader();
  const said = new TextDecoder().decode((await reader.read()).value);
  reader.releaseLock();
  expect(said).toContain("waiting on");
};

test("the command's exit code comes back and the next run gets the lock", async () => {
  const { run } = local();

  const exits = (code: number) =>
    run("heavy", "--", process.execPath, "-e", `process.exit(${code})`).exited;

  expect(await exits(7)).toBe(7);
  expect(await exits(0)).toBe(0);
});

posix("a killed wrapper's command keeps the lock until it exits", async () => {
  const { dir, run, holding, commandPid } = local();
  const holder = holding("first");
  await commandPid("first");
  holder.kill("SIGKILL");
  await holder.exited;

  const waiter = run("heavy", "--", "touch", join(dir, "second.ran"));
  // It started after the wrapper's exit, so a lock the wrapper alone held would have been free.
  await saysWaiting(waiter);
  expect(existsSync(join(dir, "second.ran"))).toBe(false);

  writeFileSync(join(dir, "first.stop"), "");
  expect(await waiter.exited).toBe(0);
  expect(existsSync(join(dir, "second.ran"))).toBe(true);
});

posix(
  "when the holder and its command are killed, contenders take the lock one at a time",
  async () => {
    const { dir, run, holding, commandPid } = local();
    const holder = holding("first");
    const firstPid = await commandPid("first");

    // Each fails if another is inside: mkdir is the overlap check.
    const inside = join(dir, "inside");

    const contenders = Array.from({ length: 6 }, () =>
      run("heavy", "--", "sh", "-c", `mkdir "${inside}" || exit 9; sleep 0.1; rmdir "${inside}"`)
    );

    await Promise.all(contenders.map(saysWaiting));
    process.kill(firstPid, "SIGKILL");
    holder.kill("SIGKILL");
    expect(await Promise.all(contenders.map((child) => child.exited))).toEqual([0, 0, 0, 0, 0, 0]);
  },
  60_000
);

test("an unknown lease or a missing command is a usage error", async () => {
  const { run } = local();
  const unknown = run("gpu", "--", "true");
  expect(await unknown.exited).toBe(2);
  expect(await new Response(unknown.stderr).text()).toContain("bench|smoke|heavy");
  expect(await run("heavy", "--").exited).toBe(2);
});

// A FIFO would block a plain open; a directory or a symlink isn't a lock file of this user's.
posix.each([
  ["a FIFO", (at: string) => execFileSync("mkfifo", [at])],
  ["a directory", (at: string) => mkdirSync(at)],
  ["a symlink", (at: string) => symlinkSync(join(at, "..", "victim"), at)],
] as const)("%s at the lock path is refused at once, never opened through", async (_, plant) => {
  const { dir, run } = local();
  writeFileSync(join(dir, "victim"), "keep");
  plant(join(dir, "polaris-heavy.lock"));
  const child = run("heavy", "--", "touch", join(dir, "ran"));
  expect(await child.exited).toBe(1);
  expect(await new Response(child.stderr).text()).toContain("is not a lock file of this user's");
  expect(existsSync(join(dir, "ran"))).toBe(false);
  expect(readFileSync(join(dir, "victim"), "utf8")).toBe("keep");
});

const HOLD = `const fs = require("node:fs"), at = process.argv[1];
fs.writeFileSync(at + ".pid.tmp", String(process.pid));
fs.renameSync(at + ".pid.tmp", at + ".pid");
while (!fs.existsSync(at + ".stop")) await Bun.sleep(20);`;

/** Exits 9 when the process with the given pid still runs. */
const AFTER = `let alive = true;
try { process.kill(Number(process.argv[1]), 0); } catch { alive = false; }
process.exit(alive ? 9 : 0);`;

// On Windows a run with the Host socket takes the same lock as one without (ENG-1325, ENG-1743).
test.each(windows ? [undefined, "\\\\.\\pipe\\polaris-lease-test"] : [undefined])(
  "after a wrapper is killed, no run starts while its command lives, and the next one then does (Host socket: %p)",
  async (socket) => {
    const { dir, run, commandPid } = local();
    const holder = run("heavy", "--", process.execPath, "-e", HOLD, join(dir, "first"));
    const pid = await commandPid("first");
    const { env } = local(socket);

    const contend = () => {
      const child = Bun.spawn(
        [process.execPath, cli, "heavy", "--", process.execPath, "-e", AFTER, String(pid)],
        { env: { ...env, POLARIS_LEASE_LOCK_DIR: dir }, stdout: "ignore", stderr: "pipe" }
      );

      children.push(child);

      return child;
    };

    const early = contend();
    await saysWaiting(early);
    holder.kill("SIGKILL");
    await holder.exited;

    // Asks only after the wrapper's exit; it waits, or runs because Windows ended the command too.
    const late = contend();
    await late.stderr.getReader().read();

    writeFileSync(join(dir, "first.stop"), "");
    expect(await Promise.all([early.exited, late.exited])).toEqual([0, 0]);
  },
  30_000
);

/** Windows with the lock file open elsewhere for the first `busy` tries, or refusing with `error`. */
const fakeWindows = (busy: number, error = 32) => {
  const open = new Set<bigint>();
  let tries = 0;

  const locks: WindowsLocks = {
    openAlone: () => {
      if (tries++ < busy) return { refused: error };
      open.add(7n);

      return { handle: 7n };
    },
    close: (handle) => {
      if (!open.delete(handle)) throw new Error("closed a handle that isn't open");
    },
  };

  return { locks, open };
};

test("the Windows lock waits out a sharing violation, and releasing it twice closes it once", async () => {
  const { locks, open } = fakeWindows(2);
  const lock = await takeWindowsLock("heavy.lock", locks);
  expect([...open]).toEqual([7n]);
  lock.release();
  lock.release();
  expect(open.size).toBe(0);
});

test("the Windows lock refuses any other error instead of waiting forever", async () => {
  const failure = await takeWindowsLock("heavy.lock", fakeWindows(1, 5).locks).then(
    () => null,
    (error: Error) => error
  );

  expect(failure).toBeInstanceOf(LocalLeaseRefused);
  expect(failure?.message).toContain("Win32 error 5");
});

const smoke = join(import.meta.dir, "../apps/desktop/scripts/smoke.ts");

// Playwright's Electron launcher doesn't connect under Bun, so the smokes run under Node (ENG-1554).
posix("the Desktop smoke loads under Node and waits for its lease", async () => {
  const { dir, env, run } = local();

  const holder = run(
    "smoke",
    "--",
    "sh",
    "-c",
    `touch "${dir}/held"; while [ ! -f "${dir}/stop" ]; do sleep 0.02; done`
  );

  await until(() => existsSync(join(dir, "held")), "the holder to take the smoke lease");
  const waiter = Bun.spawn(["node", smoke], { env, stdout: "ignore", stderr: "pipe" });
  children.push(waiter);
  await saysWaiting(waiter);

  // Stopped while it waits: the smoke itself must never start here.
  waiter.kill("SIGTERM");
  expect(await waiter.exited).toBe(143);
  writeFileSync(join(dir, "stop"), "");
  expect(await holder.exited).toBe(0);
});

test("a script under Node runs once, holding its lease, and its exit code comes back", async () => {
  const { dir, env } = local();
  const script = join(dir, "script.ts");
  writeFileSync(
    script,
    `import { appendFileSync } from "node:fs";
import { takeScriptLease } from ${JSON.stringify(pathToFileURL(cli).href)};
await takeScriptLease("bench");
appendFileSync(${JSON.stringify(join(dir, "ran"))}, [process.env.POLARIS_LEASE_HELD, process.versions.bun, process.argv[2]].join() + ";");
process.exit(5);
`
  );

  const child = Bun.spawn(["node", script, "arg"], { env, stdout: "ignore", stderr: "ignore" });
  children.push(child);
  expect(await child.exited).toBe(5);
  expect(readFileSync(join(dir, "ran"), "utf8")).toBe("bench,,arg;");
});
