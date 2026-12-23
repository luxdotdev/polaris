import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { countLoaded, isOver, limitsFor, startupModules } from "./startup.ts";

const dir = realpathSync(mkdtempSync(join(tmpdir(), "polaris-startup-test-")));

afterAll(() => rmSync(dir, { recursive: true, force: true }));

// The Daemon isn't started from source on Windows (tooling/imports/README.md).
test.skipIf(process.platform === "win32")(
  "a module the Daemon loads through a dynamic import at start is counted",
  async () => {
    writeFileSync(join(dir, "heavy.ts"), "export const heavy = 1;\n");
    writeFileSync(join(dir, "eager.ts"), 'export const { heavy } = await import("./heavy.ts");\n');

    const [plain, planted] = await Promise.all([
      startupModules(),
      startupModules(["--preload", join(dir, "eager.ts")]),
    ]);

    const added = planted.filter((path) => !plain.includes(path));

    expect(added.map((path) => basename(path)).sort()).toEqual(["eager.ts", "heavy.ts"]);
    expect(isOver(countLoaded(plain), countLoaded(plain))).toBe(false);
    expect(isOver(countLoaded(planted), countLoaded(plain))).toBe(true);
  },
  60_000
);

test("Windows is held to its own recorded count, and to none before one is recorded", () => {
  const linux = { polaris: 10, dependencies: 5 };
  const windows = { polaris: 12, dependencies: 5 };

  expect(limitsFor("linux", { ...linux, windows })).toMatchObject(linux);
  expect(limitsFor("win32", { ...linux, windows })).toEqual(windows);
  expect(limitsFor("win32", linux)).toBeNull();
});
