import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "../../engine/testing.ts";
import { removeTempDir } from "../../git/testing.ts";
import { launchPath, restartReason } from "./AppServer.ts";
import { appServerExecutable, executableOf } from "./executable.ts";

const cleanup: Array<string> = [];

afterEach(() => {
  for (const dir of cleanup.splice(0)) removeTempDir(dir);
});

/** A `/proc` entry: its binary, its arguments and its children. */
const entry = (
  proc: string,
  pid: number,
  exe: string,
  argv: ReadonlyArray<string>,
  children: ReadonlyArray<number> = []
) => {
  const dir = join(proc, String(pid));
  mkdirSync(join(dir, "task", String(pid)), { recursive: true });
  symlinkSync(exe, join(dir, "exe"));
  writeFileSync(join(dir, "cmdline"), `${argv.join("\0")}\0`);
  writeFileSync(join(dir, "task", String(pid), "children"), children.map((c) => `${c} `).join(""));
};

const fakeProc = () => {
  const proc = tempDir();
  cleanup.push(proc);

  return proc;
};

// `/proc` is Linux's; Windows resolves these POSIX link targets to drive paths. Nothing reads it there.
const posixLinks = test.skipIf(process.platform === "win32");

const NATIVE = "/home/lucas/.codex/packages/standalone/releases/0.164.0/bin/codex";

describe("the app-server's binary", () => {
  posixLinks("is the recorded process's own when Codex runs natively", () => {
    const proc = fakeProc();
    entry(proc, 40, NATIVE, ["codex", "app-server", "--listen", "unix:///s"]);

    expect(executableOf(40, proc)).toBe(NATIVE);
  });

  posixLinks("is the native child an npm launcher starts, not node", () => {
    const proc = fakeProc();
    const vendored = "/home/lucas/.npm-global/lib/node_modules/@openai/codex/vendor/codex";
    entry(
      proc,
      40,
      "/usr/bin/node",
      ["node", "/home/lucas/.npm-global/bin/codex", "app-server"],
      [41, 42]
    );
    entry(proc, 41, "/usr/bin/cat", ["cat"]);
    entry(proc, 42, vendored, [vendored, "app-server", "--listen", "unix:///s"]);

    expect(executableOf(40, proc)).toBe(vendored);
  });

  test("is unknown when the process is gone", () => {
    expect(executableOf(40, fakeProc())).toBeNull();
  });
});

const onMac = test.skipIf(process.platform !== "darwin");

/** A live process tree, killed after the test; its state file names the top process. */
const recorded = (argv: ReadonlyArray<string>) => {
  const dir = fakeProc();
  const child = Bun.spawn([...argv], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  const stateFile = join(dir, "codex-app-server.json");
  writeFileSync(
    stateFile,
    JSON.stringify({
      pid: child.pid,
      version: null,
      codexPath: argv[0],
      socketPath: "/s",
      startedAt: 0,
    })
  );

  return { stateFile, kill: () => child.kill("SIGKILL") };
};

/** Polls until the tree has started its children: `ps` sees them only once they exec. */
const settled = async (read: () => string | null, expected: string) => {
  for (let tries = 0; tries < 50 && read() !== expected; tries += 1) await Bun.sleep(20);

  return read();
};

// ENG-1163: on macOS Codex's fs helper re-runs its own binary under Seatbelt; unreadable, every thread failed.
describe("the app-server's binary on macOS", () => {
  onMac("is the recorded process's own binary", async () => {
    const server = recorded(["/bin/sleep", "30"]);

    try {
      expect(
        await settled(() => appServerExecutable(server.stateFile, "darwin"), "/bin/sleep")
      ).toBe("/bin/sleep");
    } finally {
      server.kill();
    }
  });

  onMac("is the app-server child a launcher starts, not the launcher", async () => {
    const server = recorded(["/bin/zsh", "-c", "(exec -a app-server /bin/sleep 30) & wait"]);

    try {
      expect(
        await settled(() => appServerExecutable(server.stateFile, "darwin"), "/bin/sleep")
      ).toBe("/bin/sleep");
    } finally {
      server.kill();
    }
  });
});

describe("starting Codex", () => {
  posixLinks("goes by the real path, since Codex's sandbox can re-run only that", () => {
    const dir = realpathSync(fakeProc());
    const real = join(dir, "codex");
    writeFileSync(real, "");
    symlinkSync(real, join(dir, "link"));

    expect(launchPath(join(dir, "link"))).toBe(real);
  });

  posixLinks("replaces an idle server a link started, once", () => {
    const dir = realpathSync(fakeProc());
    writeFileSync(join(dir, "codex"), "");
    symlinkSync(join(dir, "codex"), join(dir, "link"));
    const state = { pid: 1, version: "1.0.0", socketPath: "/s", startedAt: 0, sanitizedEnv: true };

    expect(restartReason({ ...state, codexPath: join(dir, "link") }, "1.0.0")).not.toBeNull();
    expect(
      restartReason(
        { ...state, codexPath: join(dir, "link"), launchedBy: join(dir, "codex") },
        "1.0.0"
      )
    ).toBeNull();
    expect(restartReason({ ...state, codexPath: join(dir, "codex") }, "1.0.0")).toBeNull();
  });
});
