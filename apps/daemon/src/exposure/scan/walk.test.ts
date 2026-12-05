import { expect, test } from "bun:test";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { suiteTempDir } from "../../platform/tempDir.testing.ts";
import { listFiles, MAX_SOURCE_BYTES, readText } from "./walk.ts";

const dirs = suiteTempDir("exposure-walk-");

test("a source file swapped for a symlink after listing isn't followed out of the checkout", async () => {
  const root = dirs();
  const outside = dirs();
  writeFileSync(join(outside, "secret.ts"), "export const key = 'outside';\n");
  writeFileSync(join(root, "server.ts"), "app.get('/', handler);\n");

  const { files } = await listFiles(root);
  expect(files).toEqual(["server.ts"]);

  rmSync(join(root, "server.ts"));
  symlinkSync(join(outside, "secret.ts"), join(root, "server.ts"));

  expect(await readText(root, "server.ts")).toBeUndefined();
});

test("a file over the size limit isn't read", async () => {
  const root = dirs();
  writeFileSync(join(root, "bundle.js"), "x".repeat(MAX_SOURCE_BYTES + 1));
  writeFileSync(join(root, "server.ts"), "ok");

  expect(await readText(root, "bundle.js")).toBeUndefined();
  expect(await readText(root, "server.ts")).toBe("ok");
});

test("a checkout of empty folders stops at the entry budget and says the listing was cut", async () => {
  const root = dirs();

  for (let index = 0; index < 300; index++)
    mkdirSync(join(root, `d${index}`, "e", "f"), { recursive: true });
  writeFileSync(join(root, "server.ts"), "ok");

  const listing = await listFiles(root, { files: 1_000, entries: 100 });

  expect(listing.truncated).toBe(true);
  expect(listing.files).toEqual([]);
});

test("a listing within its budgets is complete", async () => {
  const root = dirs();
  mkdirSync(join(root, "a", "b"), { recursive: true });
  writeFileSync(join(root, "a", "b", "server.ts"), "ok");

  expect(await listFiles(root, { files: 1_000, entries: 100 })).toEqual({
    files: ["a/b/server.ts"],
    truncated: false,
  });
});
