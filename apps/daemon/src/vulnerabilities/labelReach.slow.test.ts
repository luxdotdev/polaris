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

const labels = async (
  cwd: string,
  base: string,
  paths = ["first.ts", "second.ts", "notes.md"],
  pinned: Parameters<typeof unchangedCode>[3] = []
) => {
  const locations = paths.map((path) =>
    VulnerabilityLocation.cases.Code.make({ path, lines: { start: 1, end: 1 } })
  );

  const classify = await Effect.runPromise(unchangedCode(cwd, base, locations, pinned));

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

test(
  "V-76: an unchanged file that uses a changed module counts, at any depth, and the rest stay labelled",
  () =>
    repo(async (cwd, base) => {
      write(cwd, "first.ts", "export const value = 10;\n");
      await commitAll(cwd, "Change the value two modules read");

      expect(await labels(cwd, base, ["bridge.ts", "entry.ts", "second.ts", "notes.md"])).toEqual([
        false,
        false,
        true,
        true,
      ]);
    }),
  HEAVY_GIT_MS
);

test(
  "V-76: an unchanged file whose import a change deletes or shadows counts",
  () =>
    repo(async (cwd) => {
      write(cwd, "reader.ts", "export { value } from './second.js';\n");
      const base = await commitAll(cwd, "Read through the emitted name");
      write(cwd, "second.js", "export const value = 20;\n");
      const shadowed = await commitAll(cwd, "Add a module beside the source");

      expect(await labels(cwd, base, ["reader.ts", "first.ts"])).toEqual([false, true]);
      await gitText(cwd, ["rm", "-q", "second.js"]);
      await commitAll(cwd, "Remove it again");
      expect(await labels(cwd, shadowed, ["reader.ts"])).toEqual([false]);

      // Only the accepted commit had the module: neither the base nor the checkout names it.
      expect(await labels(cwd, base, ["reader.ts", "first.ts"])).toEqual([true, true]);
      const accepted = [{ base, head: shadowed }];
      expect(await labels(cwd, base, ["reader.ts", "first.ts"], accepted)).toEqual([false, true]);
    }),
  HEAVY_GIT_MS
);

test.each([
  ["a package or alias import", "wide.ts", "import { value } from '@fixtures/first';\n"],
  ["an unresolved import", "wide.ts", "export { value } from './missing';\n"],
  ["a computed loader", "wide.ts", "export const load = (name: string) => import(name);\n"],
  ["build commands", "CMakeLists.txt", "execute_process(COMMAND node first.ts)\n"],
  ["configured commands", "tasks.json", '{"tasks":[{"command":"node first.ts"}]}\n'],
  ["package scripts", "package.json", '{"scripts":{"build":"node first.ts"}}\n'],
  ["a language the scan cannot read", "tool.py", "print('ready')\n"],
])(
  "V-76: a cited file with %s cannot rule out the change, without hiding the others",
  (_reason, path, text) =>
    repo(async (cwd) => {
      write(cwd, path, text);
      const base = await commitAll(cwd, "Add a file with unknown dependencies");

      expect(await labels(cwd, base, [path, "second.ts"])).toEqual([true, true]);
      write(cwd, "first.ts", "export const value = 10;\n");
      await commitAll(cwd, "Change a value");
      expect(await labels(cwd, base, [path, "second.ts"])).toEqual([false, true]);
    }),
  HEAVY_GIT_MS
);

test(
  "V-76: a cited file with more dependencies than the scan reads counts",
  () =>
    repo(async (cwd) => {
      for (let i = 0; i < 100; i += 1)
        write(cwd, `chain${i}.ts`, `export { value } from './chain${i + 1}';\n`);
      write(cwd, "chain100.ts", "export { value } from './first';\n");
      const base = await commitAll(cwd, "Add a long chain of modules");
      write(cwd, "first.ts", "export const value = 10;\n");
      await commitAll(cwd, "Change the value at its end");

      expect(await labels(cwd, base, ["second.ts", "chain0.ts"])).toEqual([true, false]);
    }),
  HEAVY_GIT_MS
);

test(
  "V-76: a cited file that imports JSON data keeps its label",
  () =>
    repo(async (cwd) => {
      write(cwd, "shade.ts", "import settings from './settings.json';\nexport default settings;\n");
      const base = await commitAll(cwd, "Read the settings");
      write(cwd, "first.ts", "export const value = 10;\n");
      await commitAll(cwd, "Change an unrelated value");

      expect(await labels(cwd, base, ["shade.ts"])).toEqual([true]);
    }),
  HEAVY_GIT_MS
);
