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

/** Bun code that signals readiness once exec'd, then waits; `app-server` lands in argv. */
const SLEEPS = 'process.stdout.write("READY\\n"); await Bun.sleep(30_000)';

/** Bun code that starts an `app-server` child running `binary` (inheriting stdout), then waits. */
const startsAppServer = (binary: string) =>
  `Bun.spawn([${JSON.stringify(binary)}, "-e", ${JSON.stringify(SLEEPS)}, "app-server"], { stdout: "inherit" }); await Bun.sleep(30_000)`;

const waitReady = async (stdout: ReadableStream<Uint8Array>, label: string) => {
  const reader = stdout.getReader();
  const decoder = new TextDecoder();
  let text = "";

  const read = async () => {
    for (;;) {
      const { done, value } = await reader.read();

      if (done) throw new Error(`process exited before READY (${label})`);
      text += decoder.decode(value, { stream: true });

      if (text.includes("READY\n")) return;
    }
  };

  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    await Promise.race([
      read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`timed out waiting for READY (${label})`)),
          15_000
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    await reader.cancel().catch(() => {});
  }
};

/** A live process tree, killed after the test; its state file says the Daemon started `launchedBy`. */
const recorded = async (argv: ReadonlyArray<string>, launchedBy: string) => {
  const dir = fakeProc();
  const child = Bun.spawn([...argv], { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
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

  const kill = async () => {
    Bun.spawnSync(["/usr/bin/pkill", "-KILL", "-P", String(child.pid)]);
    child.kill("SIGKILL");
    await child.exited;
  };

  try {
    await waitReady(child.stdout, argv.join(" "));
  } catch (error) {
    await kill();
    throw error;
  }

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

/** Runs `argv` as the recorded app-server and reads what would be granted. */
const granted = async (argv: ReadonlyArray<string>, launchedBy: string) => {
  const server = await recorded(argv, launchedBy);

  try {
    return appServerExecutable(server.stateFile, "darwin");
  } finally {
    await server.kill();
  }
};

// ENG-1163: on macOS Codex's fs helper re-runs its own binary under Seatbelt; unreadable, every thread failed.
describe("the app-server's binary on macOS", () => {
  onMac("is the recorded process's own when it is the Codex the Daemon started", async () => {
    const codex = bunAt(realpathSync(fakeProc()), "codex");
    const server = await recorded([codex, "-e", SLEEPS], codex);

    try {
      expect(appServerExecutable(server.stateFile, "darwin")).toBe(codex);
    } finally {
      await server.kill();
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

  onMac("is never a renamed copy the Daemon didn't start", async () => {
    const decoy = bunAt(realpathSync(fakeProc()), "codex");
    const server = await recorded([decoy, "-e", SLEEPS], "/opt/homebrew/bin/codex");

    try {
      expect(appServerExecutable(server.stateFile, "darwin")).toBeNull();
    } finally {
      await server.kill();
    }
  });
});
