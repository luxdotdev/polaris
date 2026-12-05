import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { isDirectoryMissing } from "./presence.ts";

const root = mkdtempSync(join(tmpdir(), "presence-"));

const locked = join(root, "locked");

afterAll(() => {
  chmodSync(locked, 0o755);
  rmSync(root, { recursive: true, force: true });
});

mkdirSync(join(root, "here"));

writeFileSync(join(root, "file"), "");

mkdirSync(join(locked, "inside"), { recursive: true });

chmodSync(locked, 0o000);

describe("isDirectoryMissing", () => {
  test.each([
    ["a directory", join(root, "here"), false],
    ["nothing (ENOENT)", join(root, "gone"), true],
    ["a file", join(root, "file"), true],
    // Windows stat reports a path through a file as ENOENT, so it counts as missing there.
    ["a path through a file (ENOTDIR)", join(root, "file", "below"), process.platform === "win32"],
    ["a directory it may not read (EACCES)", join(locked, "inside"), false],
  ])("%s", async (_, path, missing) => {
    expect(await Effect.runPromise(isDirectoryMissing(path))).toBe(missing);
  });
});
