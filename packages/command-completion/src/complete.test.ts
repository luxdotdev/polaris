import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WITHFIG_COMMIT } from "../scripts/spec-list.ts";
import { complete, completeSync } from "./complete.ts";
import { scoreMatch } from "./rank.ts";
import { createSpecRegistry, hasSpec, listCommands, preloadSpec } from "./registry.ts";

describe("lazy loading, ranking and sync latency", () => {
  test("loads specs lazily one command at a time", async () => {
    const registry = createSpecRegistry();

    expect(registry.getCached("git")).toBeNull();
    expect(registry.getCached("npm")).toBeNull();
    expect(registry.getCached("docker")).toBeNull();

    // Sync fast path returns empty before the spec is loaded.
    expect(completeSync("git che", 7, { registry })).toEqual([]);

    const results = await complete("git che", 7, { cwd: "/repo", registry });

    expect(results.map((s) => s.name)).toContain("checkout");
    expect(registry.getCached("git")).not.toBeNull();
    expect(registry.getCached("npm")).toBeNull();
    expect(registry.getCached("docker")).toBeNull();

    // Subsequent sync calls hit the in-memory cache immediately.
    const syncResults = completeSync("git che", 7, { registry });

    expect(syncResults.map((s) => s.name)).toContain("checkout");
  });

  test("ranks exact > prefix > fuzzy matches and keeps hidden suggestions exact-only", async () => {
    const exact = scoreMatch("checkout", "checkout");
    const prefix = scoreMatch("checkout", "che");
    const fuzzy = scoreMatch("cherry-pick", "cp");

    expect(exact).not.toBeNull();
    expect(prefix).not.toBeNull();
    expect(fuzzy).not.toBeNull();
    expect(exact!.score).toBeGreaterThan(prefix!.score);
    expect(prefix!.score).toBeGreaterThan(fuzzy!.score);

    await preloadSpec("cd");

    const hiddenOmitted = completeSync("cd ", 3);

    expect(hiddenOmitted.map((s) => s.name)).not.toContain("-");

    const hiddenExact = completeSync("cd -", 4);

    expect(hiddenExact.map((s) => s.name)).toContain("-");
  });

  test("vendored specs carry MIT attribution headers, zero Node imports and load cleanly", async () => {
    const vendorDir = join(import.meta.dir, "..", "vendor");
    const specsDir = join(vendorDir, "specs");

    expect(existsSync(join(vendorDir, "LICENSE"))).toBe(true);
    expect(hasSpec("git")).toBe(true);
    expect(hasSpec("npm")).toBe(true);
    expect(hasSpec("docker")).toBe(true);
    expect(listCommands().length).toBeGreaterThanOrEqual(150);

    const expectedHeader = `// Portions adapted from withfig/autocomplete@${WITHFIG_COMMIT} (MIT)`;
    const files = readdirSync(specsDir).filter((name) => name.endsWith(".mjs"));

    expect(files.length).toBeGreaterThanOrEqual(150);

    for (const file of files) {
      const text = readFileSync(join(specsDir, file), "utf8");

      expect(text.startsWith(expectedHeader)).toBe(true);
      expect(text.includes("node:")).toBe(false);
    }

    const registry = createSpecRegistry();
    const loaded = await Promise.all(registry.list().map((command) => registry.load(command)));

    expect(loaded.every((spec) => spec !== null)).toBe(true);

    const figTypesHeader = readFileSync(join(import.meta.dir, "figTypes.ts"), "utf8").split(
      "\n"
    )[0];

    const figGenHeader = readFileSync(join(import.meta.dir, "figGenerators.ts"), "utf8").split(
      "\n"
    )[0];

    expect(figTypesHeader).toBe(
      "// Portions adapted from withfig/autocomplete-tools@18e5c67 (MIT)"
    );
    expect(figGenHeader).toBe("// Portions adapted from withfig/autocomplete-tools@52e96b6 (MIT)");
  });
});

describe("inside a backtick command substitution (V-184)", () => {
  const suggest = (line: string, values: ReadonlyArray<string>) =>
    complete(line, line.length, {
      cwd: "/workspace",
      registry: (() => {
        const registry = createSpecRegistry();

        registry.register("ref", { name: "ref", args: { generators: { script: ["refs"] } } });

        return registry;
      })(),
      runGenerator: async () => ({
        stdout: values.join("\n"),
        exitCode: 0,
        truncated: false,
        cached: false,
      }),
    });

  test.each([
    ["ref ", false],
    ["echo `ref ", true],
    ["echo `ref '", true],
    ['echo `ref "', true],
    ["echo $(echo `ref ", true],
    ["echo `date`; ref ", false],
    ["echo \\`; ref ", false],
  ])("%s withholds values the shell would unescape: %p", async (line, withheld) => {
    const live = ["fix`id`", "fix$IFS", "fix\\x"];
    const names = (await suggest(line, ["feat/it's ok", ...live])).map(({ name }) => name);

    expect(names).toContain("feat/it's ok");
    expect(names.filter((name) => live.includes(name))).toHaveLength(withheld ? 0 : live.length);
  });

  test("every suggestion offered there reaches the command as its own text and runs nothing", async () => {
    const scratch = mkdtempSync(join(tmpdir(), "polaris-backticks-"));

    try {
      const marker = join(scratch, "marker");
      const plain = ["feat/it's ok", 'a"b', "x;id", "~root", "a&b|c", "=ls", "é*?[1]{a,b}#!"];
      const hostile = [`fix\`touch$IFS${marker}\``, `fix$(touch$IFS${marker})`, "back\\slash"];

      const shells = [Bun.which("zsh"), Bun.which("bash"), "/bin/bash"].filter(
        (path, index, all): path is string =>
          path !== null && existsSync(path) && all.indexOf(path) === index
      );

      for (const quote of ["", "'", '"']) {
        const line = `echo \`ref ${quote}`;
        const offered = await suggest(line, [...plain, ...hostile]);

        expect(offered.map(({ name }) => name).toSorted()).toEqual(plain.toSorted());

        for (const { name, insertValue, replaceStart } of offered) {
          const typed = `${line.slice(0, replaceStart)}${insertValue}${quote}\``;
          const script = `ref() { printf '<%s>' "$1" >"$OUT"; }\n${typed}`;

          for (const shell of shells) {
            const out = join(scratch, "out");
            const flags = shell.endsWith("zsh") ? ["-f"] : ["--norc", "--noprofile"];

            Bun.spawnSync([shell, ...flags, "-c", script], {
              env: { PATH: process.env.PATH ?? "/usr/bin:/bin", LC_ALL: "C", OUT: out },
            });

            expect(readFileSync(out, "utf8")).toBe(`<${name}>`);
          }
        }
      }

      expect(existsSync(marker)).toBe(false);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
