/**
 * Test preload: each isolated file gets a disposable temp root, home environment and Git config.
 * POLARIS_HOME never points to the caller's `~/.polaris` (ENG-826).
 */
import { afterAll, beforeAll } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "./pbtSeed.ts";
import { pinTestEnvironment } from "./environment.ts";

const root = mkdtempSync(join(tmpdir(), "polaris-test-run-"));

process.env.TMPDIR = root;

// Windows' tmpdir() reads TEMP and TMP, never TMPDIR.
if (process.platform === "win32") {
  process.env.TEMP = root;
  process.env.TMP = root;
}

const home = join(root, "home");

pinTestEnvironment(process.env, home, join(root, "polaris-home"));

mkdirSync(home);

// `--rerun-each` runs the hooks again but not this module: each rerun recreates the root.
beforeAll(() => {
  mkdirSync(home, { recursive: true });
});

// A preload's afterAll runs once, after every test file. Windows may still hold a file
// (EBUSY, EPERM): retry, then leave it, as a CI runner is discarded anyway.
afterAll(() => {
  try {
    // MSYS shares its /tmp mount across processes, so Windows must retain the empty root.
    const paths =
      process.platform === "win32" ? readdirSync(root).map((name) => join(root, name)) : [root];

    for (const path of paths)
      rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch (cause) {
    if (process.platform !== "win32") throw cause;
    console.warn(`left the test run's temp root ${root}: ${String(cause)}`);
  }
});
