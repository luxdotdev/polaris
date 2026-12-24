import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { complete } from "./complete.ts";
import { createSpecRegistry } from "./registry.ts";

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
  }, 60_000);
});
