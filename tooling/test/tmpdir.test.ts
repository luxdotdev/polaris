import { expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("the preload removes temporary contents and retains the Windows MSYS mount root", () => {
  const dir = mkdtempSync(join(tmpdir(), "preload-cleanup-"));
  const receipt = join(dir, "root.txt");
  const fixture = join(dir, "cleanup.test.ts");

  try {
    writeFileSync(
      fixture,
      `import { test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
test("creates temporary contents", () => {
  const root = tmpdir();
  writeFileSync(${JSON.stringify(receipt)}, root);
  mkdirSync(join(root, "nested"));
  writeFileSync(join(root, "nested", "secret.txt"), "temporary secret");
  writeFileSync(join(root, "file.txt"), "temporary file");
});
`
    );

    const child = Bun.spawnSync(
      [process.execPath, "test", "--preload", join(import.meta.dir, "tmpdir.ts"), fixture],
      { cwd: dir, stdout: "pipe", stderr: "pipe" }
    );

    expect(child.exitCode).toBe(0);
    const root = readFileSync(receipt, "utf8");
    expect(root).not.toBe(tmpdir());

    if (process.platform === "win32") {
      expect(existsSync(root)).toBe(true);
      expect(readdirSync(root)).toEqual([]);
      rmSync(root, { recursive: true });
    } else {
      expect(existsSync(root)).toBe(false);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the preload hides the caller's home, Git config and Agent Session and pins child locale and time zone", () => {
  const dir = mkdtempSync(join(tmpdir(), "preload-home-"));
  const rootReceipt = join(dir, "root.txt");
  const receipt = join(dir, "env.json");
  const fixture = join(dir, "home.test.ts");
  const callerHome = join(realpathSync(dir), "real-home");
  const callerConfig = join(dir, "caller.gitconfig");

  try {
    writeFileSync(callerConfig, "[user]\n\tname = Caller\n");
    writeFileSync(
      fixture,
      `import { test } from "bun:test";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
test("reads the environment", () => {
  const { HOME, POLARIS_HOME, POLARIS_HOST_SOCKET, POLARIS_SESSION_ID, LC_ALL, GIT_CONFIG_SYSTEM, QUINT_HOME, POLARIS_TEST_CALLER_HOME } = process.env;
  const git = Bun.spawnSync(["git", "config", "--global", "--get", "user.name"], { env: process.env });
  writeFileSync(HOME + "/.gitconfig", "[user]\\n\\tname = Fixture\\n");
  const fixture = Bun.spawnSync(["git", "config", "--global", "--get", "user.name"], { env: process.env });
  const cache = Bun.spawnSync([process.execPath, "pm", "cache"], { env: process.env });
  const timezone = new Date("2026-01-01").getTimezoneOffset();
  writeFileSync(${JSON.stringify(rootReceipt)}, tmpdir());
  writeFileSync(${JSON.stringify(receipt)}, JSON.stringify({ HOME, POLARIS_HOME, POLARIS_HOST_SOCKET, POLARIS_SESSION_ID, LC_ALL, GIT_CONFIG_SYSTEM, QUINT_HOME, POLARIS_TEST_CALLER_HOME, bunCache: cache.stdout.toString().trim(), timezone, gitExit: git.exitCode, fixtureName: fixture.stdout.toString().trim() }));
});
`
    );

    const child = Bun.spawnSync(
      [process.execPath, "test", "--preload", join(import.meta.dir, "tmpdir.ts"), fixture],
      {
        cwd: dir,
        env: {
          ...process.env,
          HOME: callerHome,
          POLARIS_TEST_CALLER_HOME: undefined,
          QUINT_HOME: undefined,
          BUN_INSTALL: undefined,
          BUN_INSTALL_CACHE_DIR: undefined,
          TZ: "America/New_York",
          LC_ALL: "POSIX",
          GIT_CONFIG_GLOBAL: callerConfig,
          GIT_CONFIG_SYSTEM: callerConfig,
          GIT_CONFIG_COUNT: "1",
          GIT_CONFIG_KEY_0: "user.name",
          GIT_CONFIG_VALUE_0: "Injected",
          POLARIS_HOME: callerHome,
          POLARIS_HOST_SOCKET: join(callerHome, "daemon.sock"),
          POLARIS_SESSION_ID: "a-real-session",
        },
        stdout: "pipe",
        stderr: "pipe",
      }
    );

    expect(child.exitCode).toBe(0);
    const root = readFileSync(rootReceipt, "utf8");

    expect(readFileSync(receipt, "utf8")).toBe(
      JSON.stringify({
        HOME: join(root, "home"),
        POLARIS_HOME: join(root, "polaris-home"),
        LC_ALL: "C",
        QUINT_HOME: join(callerHome, ".quint"),
        POLARIS_TEST_CALLER_HOME: callerHome,
        bunCache: join(callerHome, ".bun", "install", "cache"),
        timezone: 0,
        gitExit: 1,
        fixtureName: "Fixture",
      })
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
