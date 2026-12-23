import { newTempDir, removeTempDirSettled } from "../../platform/tempDir.testing.ts";
import { expect, test } from "bun:test";
import { readFile, readdir, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { materializeInstrumentation } from "./assets.ts";
import { instrumentationPlugin } from "./build.ts";

test("partial extracted assets are repaired and only the newest three builds remain", async () => {
  const home = newTempDir("uf11-assets-", { short: true });

  try {
    const assets = { "register.mjs": "export {};", "sdk.cjs": "module.exports = {};" };
    const register = await materializeInstrumentation(assets, home);
    await writeFile(register, "partial");
    await writeFile(join(dirname(register), "sdk.cjs"), "partial");
    await materializeInstrumentation(assets, home);
    expect(await readFile(register, "utf8")).toBe(assets["register.mjs"]);
    expect(await readFile(join(dirname(register), "sdk.cjs"), "utf8")).toBe(assets["sdk.cjs"]);
    // Builds are kept by when they were last used, so the test sets those times.
    const usedAt = (path: string, seconds: number) => utimes(dirname(path), seconds, seconds);
    await usedAt(register, 1);
    const paths = [];

    for (let version = 0; version < 4; version++) {
      const path = await materializeInstrumentation(
        { "register.mjs": `export const version = ${version};` },
        home
      );

      paths.push(path);
      await usedAt(path, 2 + version);
    }

    expect(await Bun.file(register).exists()).toBe(false);
    expect(await Bun.file(paths[0]!).exists()).toBe(false);
    expect(await Promise.all(paths.slice(1).map((path) => Bun.file(path).exists()))).toEqual([
      true,
      true,
      true,
    ]);
    expect(await readdir(join(home, "node-instrumentation"))).toHaveLength(3);
  } finally {
    await removeTempDirSettled(home);
  }
});

test("an embedding build that misses embedded.ts is rejected", async () => {
  const root = newTempDir("uf11-embedding-", { short: true });

  try {
    const entry = join(root, "entry.ts");
    await writeFile(entry, "console.log('missing assets');");
    const plugin = await instrumentationPlugin();
    const result = await Bun.build({ entrypoints: [entry], plugins: [plugin] });
    expect(result.success).toBe(true);
    expect(() => plugin.assertEmbedded()).toThrow("embedding plugin did not run");
  } finally {
    await removeTempDirSettled(root);
  }
});
