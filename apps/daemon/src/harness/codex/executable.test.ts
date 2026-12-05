import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "../../engine/testing.ts";
import { removeTempDir } from "../../git/testing.ts";
import { launchPath, restartReason } from "./AppServer.ts";
import { executableOf } from "./executable.ts";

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

const NPM = "/home/lucas/.npm-global/lib/node_modules/@openai";

const SCRIPT = `${NPM}/codex/bin/codex.js`;

const VENDORED = `${NPM}/codex-linux-x64/vendor/x86_64-unknown-linux-musl/codex/codex`;

const SERVER = ["app-server", "--listen", "unix:///s"];

/** An npm install: `node` runs Codex's script, which starts the native binary as a child. */
const npmTree = (proc: string, child: string) => {
  entry(proc, 40, "/usr/bin/node", ["node", SCRIPT, ...SERVER], [41, 42]);
  entry(proc, 41, "/usr/bin/cat", ["cat"]);
  entry(proc, 42, child, [child, ...SERVER]);
};

describe("the app-server's binary", () => {
  posixLinks("is the recorded process's own when it is the Codex the Daemon started", () => {
    const proc = fakeProc();
    entry(proc, 40, NATIVE, ["codex", ...SERVER]);

    expect(executableOf(40, NATIVE, proc)).toBe(NATIVE);
  });

  posixLinks("stays Codex's own when a command it runs carries `app-server`", () => {
    const proc = fakeProc();
    entry(proc, 40, NATIVE, ["codex", ...SERVER], [41]);
    entry(proc, 41, "/usr/bin/bash", ["sh", "-c", "sleep 30", "app-server"]);

    expect(executableOf(40, NATIVE, proc)).toBe(NATIVE);
  });

  posixLinks("is the native child of an npm launcher running Codex's script", () => {
    const proc = fakeProc();
    npmTree(proc, VENDORED);

    expect(executableOf(40, SCRIPT, proc)).toBe(VENDORED);
  });

  // ENG-1163 review: only Codex as the Daemon started it is granted, never a look-alike.
  posixLinks.each([
    [
      "a renamed copy elsewhere",
      (proc: string) => entry(proc, 40, "/tmp/decoy/codex", ["codex", ...SERVER]),
      NATIVE,
    ],
    [
      "an npm launcher's child outside its install",
      (proc: string) => npmTree(proc, "/tmp/decoy/codex"),
      SCRIPT,
    ],
    [
      "an npm launcher's child not named codex",
      (proc: string) => npmTree(proc, `${NPM}/codex/bin/sh`),
      SCRIPT,
    ],
    [
      "a child of a parent that is no launcher of Codex's script",
      (proc: string) => {
        entry(proc, 40, "/usr/bin/bash", ["bash", "-c", "x", "app-server"], [42]);
        entry(proc, 42, VENDORED, [VENDORED, ...SERVER]);
      },
      SCRIPT,
    ],
    [
      "a node running another script",
      (proc: string) => {
        entry(proc, 40, "/usr/bin/node", ["node", "/tmp/other.js", ...SERVER], [42]);
        entry(proc, 42, VENDORED, [VENDORED, ...SERVER]);
      },
      SCRIPT,
    ],
  ] as const)("is never %s", (_name, build, expected) => {
    const proc = fakeProc();
    build(proc);

    expect(executableOf(40, expected, proc)).toBeNull();
  });

  test("is unknown when the process is gone", () => {
    expect(executableOf(40, NATIVE, fakeProc())).toBeNull();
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
