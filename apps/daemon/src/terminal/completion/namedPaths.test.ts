import { expect, test } from "bun:test";
import { homedir } from "node:os";
import { join } from "node:path";
import { posixTest } from "../../platform/testing.ts";
import { namedPaths } from "./namedPaths.ts";

const paths = (script: string | ReadonlyArray<string>, windows = false) =>
  namedPaths(script, "/work", { PATH: "/nowhere" }, windows);

posixTest("POSIX paths")("a script's plain and quoted words are named as paths", () => {
  const named = new Set(paths("list | ./'my dir'/tool --in=data/x ~/bin/y"));

  for (const path of ["/work/./my dir/tool", "/work/data/x", join(homedir(), "bin/y")])
    expect(named.has(path), path).toBe(true);
});

test.each([
  ["a quoted piece after a tilde", "~/'review'/tool"],
  ["a double-quoted piece after a tilde", '~/"review"/tool'],
  ["a nested shell", "sh -c './rev*/tool'"],
  ["a nested shell without expansions", "/bin/bash -c ./tool"],
  ["a shell nested in a shell's argument", ["sh", "-c", "zsh -c ./tool"]],
  ["-C", ["git", "-C", "sub", "status"]],
  ["-C with its directory attached", ["env", "-Csub", "./tool"]],
  ["--chdir= in shell text", "env --chdir=sub ./tool"],
  ["--cwd", ["bun", "--cwd", "sub", "run"]],
  ["more words than are looked up", Array.from({ length: 600 }, (_, n) => `w${n}`)],
])("%s can't be known before it runs", (_, script) => {
  expect(paths(script)).toBeNull();
});

test("shell text on Windows can't be known before it runs", () => {
  expect(paths("dir", true)).toBeNull();
  expect(paths(["cmd.exe", "/c", "dir"], true)).toBeNull();
});
