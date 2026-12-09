import { expect, test } from "bun:test";
import { VulnerabilityLocation } from "@polaris/protocol";
import { Effect } from "effect";
import { gitText } from "../git/git.ts";
import { commitAll, HEAVY_GIT_MS, makeRepo, removeTempDir, write } from "../git/testing.ts";
import { unchangedCode } from "./preExisting.ts";

const before = "export const enabled = false;\n";

const repo = async (run: (cwd: string, base: string) => Promise<void>) => {
  const cwd = await makeRepo({
    "caller.ts": before,
    "first.ts": "export const value = 1;\n",
    "second.ts": "export const value = 2;\n",
    "bridge.ts": "export { value } from './first';\n",
    "entry.ts": "export { value } from './bridge';\n",
    "formatter.py": "from pathlib import Path\n",
    "settings.json": '{"shade":"navy"}\n',
    "notes.md": "Notes\n",
  });

  try {
    await run(cwd, await gitText(cwd, ["rev-parse", "HEAD"]));
  } finally {
    removeTempDir(cwd);
  }
};

const labels = async (cwd: string, base: string, paths = ["first.ts", "second.ts", "notes.md"]) => {
  const locations = paths.map((path) =>
    VulnerabilityLocation.cases.Code.make({ path, lines: { start: 1, end: 1 } })
  );

  const classify = await Effect.runPromise(unchangedCode(cwd, base, locations));

  return locations.map((location) => classify?.([location]));
};

test(
  "a staged caller reaches its provider even when the working copy matches base",
  () =>
    repo(async (cwd, base) => {
      write(cwd, "caller.ts", "export { value } from './first';\n");
      await gitText(cwd, ["add", "--", "caller.ts"]);
      write(cwd, "caller.ts", before);

      expect(await labels(cwd, base)).toEqual([false, true, true]);
    }),
  HEAVY_GIT_MS
);

test.each(["import(moduleName)", "require(moduleName)", "module.require(moduleName)"])(
  "an unresolved loader argument (%s) withholds labels across target kinds",
  (load) =>
    repo(async (cwd, base) => {
      write(cwd, "caller.ts", `export const load = (moduleName: string) => ${load};\n`);
      await commitAll(cwd, "Add a module selection helper");

      expect(await labels(cwd, base)).toEqual([false, false, false]);
      expect(await labels(cwd, base, ["notes.md"])).toEqual([false]);
    }),
  HEAVY_GIT_MS
);

test.each([
  "import { value } from '#first';",
  "export { value } from '@fixtures/first';",
  "const value = require('first');",
])(
  "a module alias without a bounded target withholds all labels (%s)",
  (statement) =>
    repo(async (cwd, base) => {
      write(cwd, "caller.ts", `${statement}\n`);
      await commitAll(cwd, "Use a module alias");

      expect(await labels(cwd, base)).toEqual([false, false, false]);
    }),
  HEAVY_GIT_MS
);

test(
  "relative reach follows unchanged modules for more than one hop",
  () =>
    repo(async (cwd, base) => {
      write(cwd, "caller.ts", "export { value } from './entry';\n");
      await commitAll(cwd, "Use the existing entry module");

      expect(await labels(cwd, base)).toEqual([false, true, true]);
    }),
  HEAVY_GIT_MS
);

test(
  "a changed caller in an unsupported language cannot verify a non-source target",
  () =>
    repo(async (cwd, base) => {
      write(cwd, "formatter.py", "from pathlib import Path\nprint(Path('notes.md').read_text())\n");
      await commitAll(cwd, "Display the existing notes");

      expect(await labels(cwd, base, ["notes.md"])).toEqual([false]);
    }),
  HEAVY_GIT_MS
);

test(
  "a tracked relative JSON literal reaches that file but not unrelated files",
  () =>
    repo(async (cwd, base) => {
      write(cwd, "caller.ts", "export const settings = './settings.json';\n");
      await commitAll(cwd, "Reference existing settings");

      expect(await labels(cwd, base, ["settings.json", "notes.md", "first.ts"])).toEqual([
        false,
        true,
        true,
      ]);
    }),
  HEAVY_GIT_MS
);
