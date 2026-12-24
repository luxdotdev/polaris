import { expect, test } from "bun:test";
import { homedir } from "node:os";
import { join } from "node:path";
import { posixTest } from "../../platform/testing.ts";
import { namedPaths } from "./namedPaths.ts";

const paths = (script: string | ReadonlyArray<string>) =>
  namedPaths(script, "/work", { PATH: "/nowhere" }, false);

posixTest("POSIX paths")("an argv's arguments and the words in them are named as paths", () => {
  const named = new Set(
    paths([
      "./my dir/tool",
      "-kfMakefile",
      "-wIlib",
      "--in=data/x",
      "~/bin/y",
      "it's",
      "run('a/b')",
    ])
  );

  const expected = ["./my dir/tool", "Makefile", "lib", "data/x", "it's", "a/b"].map(
    (path) => `/work/${path}`
  );

  for (const path of [...expected, join(homedir(), "bin/y")])
    expect(named.has(path), path).toBe(true);
});

test.each([
  ["shell text", "./own-tool --help"],
  ["a shell", ["/bin/sh", "-c", "./tool"]],
  ["a shell inside an argument", ["env", "FOO=1", "xargs sh -c ./tool"]],
  ["env -S", ["env", "-S./tool a"]],
  ["env --split-string", ["env", "--split-string=./tool a"]],
  ["-C", ["git", "-C", "sub", "status"]],
  ["-C with its directory attached", ["env", "-Csub", "./tool"]],
  ["a clustered -C", ["env", "-iC", "sub", "./tool"]],
  ["a shortened --chdir", ["env", "--ch=sub", "./tool"]],
  ["a path joined to a short option", ["make", "-freview/Makefile"]],
  ["an absolute path joined to a short option", ["make", "-f/work/review/Makefile"]],
  ["--cwd", ["bun", "--cwd", "sub", "run"]],
  ["more words than are looked up", Array.from({ length: 600 }, (_, n) => `w${n}`)],
])("%s can't be known before it runs", (_, script) => {
  expect(paths(script)).toBeNull();
});

posixTest("POSIX paths")("everyday git generators keep their paths readable", () => {
  for (const script of [
    ["git", "--no-optional-locks", "branch", "-a", "--no-color", "--sort=-committerdate"],
    ["git", "log", "--oneline", "-n", "20"],
  ])
    expect(paths(script)).not.toBeNull();
});
