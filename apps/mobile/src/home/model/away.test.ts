/**
 * One away label everywhere (CONTEXT.md, rule/remote-is-normal): a Host that isn't Connected is
 * named by its real Connection State, and "offline" is said only of an Offline one.
 */
import { describe, expect, test } from "bun:test";
import { Glob } from "bun";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { awayLabel } from "./away.ts";

const SRC = join(import.meta.dir, "../..");

/** A development screen quoting a relay's failure message as its fixture. */
const FIXTURES = new Set(["link/Gallery.tsx"]);

/** Copy that says "offline": a quoted string with a space in it. */
const offlineCopy = (line: string) =>
  [...line.matchAll(/(["'`])((?:(?!\1).)*)\1/g)].some(
    ([, , text = ""]) => /offline/i.test(text) && /\s/.test(text)
  );

/** The copy is keyed on the Offline state itself, on its line or the one before. */
const keyedOnOffline = (lines: ReadonlyArray<string>, index: number) =>
  [lines[index - 1] ?? "", lines[index] ?? ""].some((line) =>
    /\boffline:|=== "offline"|\("offline"|\["offline",/.test(line)
  );

describe("away wording", () => {
  test.each([
    ["reconnecting", "vega-studio reconnecting"],
    ["needs-attention", "vega-studio needs attention"],
    ["offline", "vega-studio offline"],
  ] as const)("a %s Host is named by that state", (state, words) => {
    expect(awayLabel(state, "vega-studio.local")).toBe(words);
  });

  test("no copy says offline unless the Host's state is Offline", () => {
    const found: string[] = [];

    for (const file of new Glob("**/*.{ts,tsx}").scanSync(SRC)) {
      if (/\.test\.|\.testing\./.test(file) || FIXTURES.has(file)) continue;
      const lines = readFileSync(join(SRC, file), "utf8").split("\n");

      lines.forEach((line, index) => {
        if (/^\s*(\/\/|\*|\/\*)/.test(line) || !offlineCopy(line)) return;

        if (!keyedOnOffline(lines, index)) found.push(`${file}:${index + 1}`);
      });
    }

    expect(found).toEqual([]);
  });
});
