import { afterEach, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tempDir } from "../../engine/testing.ts";
import { removeTempDir } from "../../git/testing.ts";
import { appServerExecutable } from "./executable.ts";

// Real processes, `ps` and `lsof`: slow tier (ADR 0096).
const cleanup: Array<string> = [];

afterEach(() => {
  for (const dir of cleanup.splice(0)) removeTempDir(dir);
});

const fakeProc = () => {
  const dir = tempDir();
  cleanup.push(dir);

  return dir;
};

// A fresh copy's first exec checks its signature (about a second), more on a loaded runner.
const onMac = (name: string, run: () => void | Promise<void>) =>
  test.skipIf(process.platform !== "darwin")(name, run, 30_000);

/** Bun code that waits; `app-server` after it lands in the process's arguments. */
const SLEEPS = "await Bun.sleep(30_000)";

/** Bun code that starts an `app-server` child running `binary`, then waits. */
const startsAppServer = (binary: string) =>
  `Bun.spawn([${JSON.stringify(binary)}, "-e", ${JSON.stringify(SLEEPS)}, "app-server"]); ${SLEEPS}`;

/** A live process tree, killed after the test; its state file says the Daemon started `launchedBy`. */
const recorded = (argv: ReadonlyArray<string>, launchedBy: string) => {
  const dir = fakeProc();
  const child = Bun.spawn([...argv], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  const stateFile = join(dir, "codex-app-server.json");
  writeFileSync(
    stateFile,
    JSON.stringify({
      pid: child.pid,
      version: null,
      codexPath: launchedBy,
      socketPath: "/s",
      startedAt: 0,
      launchedBy,
    })
  );

  const kill = () => {
    Bun.spawnSync(["/usr/bin/pkill", "-KILL", "-P", String(child.pid)]);
    child.kill("SIGKILL");
  };

  return { stateFile, pid: child.pid, kill };
};

/**
 * A copy of Bun's own binary at `path` under `root`. System binaries are arm64e, which macOS
 * before 26 kills once re-signed outside the system; Bun is plain arm64 and stays signed.
 */
const bunAt = (root: string, path: string) => {
  const copy = join(root, path);
  mkdirSync(dirname(copy), { recursive: true });
  copyFileSync(process.execPath, copy);

  return copy;
};

/** An npm-like install: a `node` running Codex's script, which starts a native `codex` in it. */
const npmInstall = () => {
  const root = realpathSync(fakeProc());
  const node = bunAt(root, "bin/node");
  const native = bunAt(root, "lib/node_modules/@openai/codex-darwin-arm64/vendor/codex/codex");
  const script = join(root, "lib/node_modules/@openai/codex/bin/codex.js");
  mkdirSync(dirname(script), { recursive: true });
  writeFileSync(script, startsAppServer(native));

  return { node, script, native };
};

/** Polls until `ps` sees an `app-server` child of `pid`: children appear only once they exec. */
const childStarted = async (pid: number) => {
  const started = () =>
    Bun.spawnSync(["/bin/ps", "-A", "-o", "ppid=,args="])
      .stdout.toString()
      .split("\n")
      .some((line) => line.trim().startsWith(`${pid} `) && line.includes("app-server"));

  const deadline = Date.now() + 10_000;

  while (Date.now() < deadline && !started()) await Bun.sleep(20);
};

/** Runs `argv` as the recorded app-server and reads what would be granted. */
const granted = async (argv: ReadonlyArray<string>, launchedBy: string) => {
  const server = recorded(argv, launchedBy);

  try {
    await childStarted(server.pid);

    return appServerExecutable(server.stateFile, "darwin");
  } finally {
    server.kill();
  }
};

// ENG-1163: on macOS Codex's fs helper re-runs its own binary under Seatbelt; unreadable, every thread failed.
describe("the app-server's binary on macOS", () => {
  onMac("is the recorded process's own when it is the Codex the Daemon started", () => {
    const codex = bunAt(realpathSync(fakeProc()), "codex");
    const server = recorded([codex, "-e", SLEEPS], codex);

    try {
      expect(appServerExecutable(server.stateFile, "darwin")).toBe(codex);
    } finally {
      server.kill();
    }
  });

  onMac("stays Codex's own when a command it runs carries `app-server`", async () => {
    const codex = bunAt(realpathSync(fakeProc()), "codex");

    expect(await granted([codex, "-e", startsAppServer(process.execPath)], codex)).toBe(codex);
  });

  onMac("is the native child of an npm launcher running Codex's script", async () => {
    const npm = npmInstall();

    expect(await granted([npm.node, npm.script], npm.script)).toBe(npm.native);
  });

  onMac(
    "is never a Codex-named child of a parent that is no launcher of Codex's script",
    async () => {
      const npm = npmInstall();
      const starts = `${npm.native} -e '${SLEEPS}' app-server & wait`;

      expect(await granted(["/bin/zsh", "-c", starts, npm.script], npm.script)).toBeNull();
    }
  );

  onMac("is never a renamed copy the Daemon didn't start", () => {
    const decoy = bunAt(realpathSync(fakeProc()), "codex");
    const server = recorded([decoy, "-e", SLEEPS], "/opt/homebrew/bin/codex");

    try {
      expect(appServerExecutable(server.stateFile, "darwin")).toBeNull();
    } finally {
      server.kill();
    }
  });
});
