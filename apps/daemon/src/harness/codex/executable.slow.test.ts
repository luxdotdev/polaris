import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, copyFileSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tempDir } from "../../engine/testing.ts";
import { removeTempDir } from "../../git/testing.ts";
import { appServerExecutable } from "./executable.ts";

// Real processes, `ps`, `lsof` and `codesign`: slow tier (ADR 0096).
const cleanup: Array<string> = [];

afterEach(() => {
  for (const dir of cleanup.splice(0)) removeTempDir(dir);
});

const fakeProc = () => {
  const dir = tempDir();
  cleanup.push(dir);

  return dir;
};

const onMac = test.skipIf(process.platform !== "darwin");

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

/** A copy of a system binary at `path` under a fresh dir; macOS kills it unsigned. */
const copyOf = (of: string, path: string) => {
  const root = realpathSync(fakeProc());
  const copy = join(root, path);
  mkdirSync(dirname(copy), { recursive: true });
  copyFileSync(of, copy);
  chmodSync(copy, 0o755);
  Bun.spawnSync(["/usr/bin/codesign", "-f", "-s", "-", copy], { stderr: "ignore" });

  return { root, copy };
};

/** An npm-like install: a `node` (zsh) running Codex's script, a native `codex` (sleep) in it. */
const npmInstall = () => {
  const { root, copy: node } = copyOf("/bin/zsh", "bin/node");
  const script = join(root, "lib/node_modules/@openai/codex/bin/codex.js");
  mkdirSync(dirname(script), { recursive: true });
  writeFileSync(script, "");
  const native = join(root, "lib/node_modules/@openai/codex-darwin-arm64/vendor/codex/codex");
  mkdirSync(dirname(native), { recursive: true });
  copyFileSync("/bin/sleep", native);
  Bun.spawnSync(["/usr/bin/codesign", "-f", "-s", "-", native], { stderr: "ignore" });

  return { node, script, native, starts: `(exec -a app-server ${native} 30) & wait` };
};

/** Polls until `ps` sees an `app-server` child of `pid`: children appear only once they exec. */
const childStarted = async (pid: number) => {
  const started = () =>
    Bun.spawnSync(["/bin/ps", "-A", "-o", "ppid=,args="])
      .stdout.toString()
      .split("\n")
      .some((line) => line.trim().startsWith(`${pid} `) && line.includes("app-server"));

  for (let tries = 0; tries < 100 && !started(); tries += 1) await Bun.sleep(20);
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
    const { copy: codex } = copyOf("/bin/sleep", "codex");
    const server = recorded([codex, "30"], codex);

    try {
      expect(appServerExecutable(server.stateFile, "darwin")).toBe(codex);
    } finally {
      server.kill();
    }
  });

  onMac("stays Codex's own when a command it runs carries `app-server`", async () => {
    const { copy: codex } = copyOf("/bin/zsh", "codex");

    expect(await granted([codex, "-c", "(exec -a app-server /bin/sleep 30) & wait"], codex)).toBe(
      codex
    );
  });

  onMac("is the native child of an npm launcher running Codex's script", async () => {
    const npm = npmInstall();

    expect(await granted([npm.node, "-c", npm.starts, npm.script], npm.script)).toBe(npm.native);
  });

  onMac(
    "is never a Codex-named child of a parent that is no launcher of Codex's script",
    async () => {
      const npm = npmInstall();

      expect(await granted(["/bin/zsh", "-c", npm.starts, npm.script], npm.script)).toBeNull();
    }
  );

  onMac("is never a renamed copy the Daemon didn't start", () => {
    const { copy: decoy } = copyOf("/bin/sleep", "codex");
    const server = recorded([decoy, "30"], "/opt/homebrew/bin/codex");

    try {
      expect(appServerExecutable(server.stateFile, "darwin")).toBeNull();
    } finally {
      server.kill();
    }
  });
});
