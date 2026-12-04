import { expect, test } from "bun:test";
import { rmSync, symlinkSync, writeFileSync } from "node:fs";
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
