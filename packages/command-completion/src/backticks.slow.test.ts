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
    ["echo $'it\\'s'; ref ", false],
    ["echo $'it\\'s' `ref ", true],
    ["echo $'`'; ref ", false],
    ["echo $'`' `ref ", true],
    ["echo $$'a'; ref ", false],
    ["echo '`' `ref ", true],
    ["echo hi # a note\nref ", false],
    ["echo a#`ref ", true],
    ['echo "$(echo "a b")"; ref ', false],
    ['git commit -m "fix: x"; ref "', false],
  ])("%s withholds values the shell would unescape: %p", async (line, withheld) => {
    const live = ["fix`id`", "fix$IFS", "fix\\x"];
    const names = (await suggest(line, ["feat/it's ok", ...live])).map(({ name }) => name);

    expect(names).toContain("feat/it's ok");
    expect(names.filter((name) => live.includes(name))).toHaveLength(withheld ? 0 : live.length);
  });

  test.each([
    ["a comment zsh reads as words", "echo hi # it's\nref "],
    ["a comment with a backtick", "echo hi # `\nref "],
    ["a quote fish escapes", "echo 'a\\' `ref "],
    ["a string still open in $'", "ref $'"],
    ["the same word as a $' string", "ref $'a\\'b'"],
    ["a substitution inside double quotes", 'ref "`x '],
    ["a backtick in a string in a substitution in a string", 'echo "$(echo "x `ref '],
    ["a nested backtick", "echo `echo \\`; ref "],
    ["a here-document", "cat <<x\n`\nx\nref "],
    ["a case pattern", "echo $(case x in x) ref "],
    ["a history expansion", "!! ; ref "],
    ["an old-style arithmetic expansion", "echo $[ ; ref '"],
    ["an old-style arithmetic expansion in a string", 'echo "$[ " ; ref '],
  ])("offers no generated value after %s", async (_, line) => {
    const names = (await suggest(line, ["main"])).map(({ name }) => name);

    expect(names).not.toContain("main");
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
