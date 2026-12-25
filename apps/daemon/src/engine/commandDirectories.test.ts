import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { commandDirectories } from "./commandDirectories.ts";

test.each([
  ["bun test", ["/repo"]],
  ["cd /work && bun test", ["/work"]],
  ["cd 'my app' && bun test", ["/repo/my app"]],
  ['cd "/my app"; bun test', ["/my app"]],
  ["bun run lint && cd apps/web && bun test", ["/repo", "/repo/apps/web"]],
  ["(cd ../other && bun test)", ["/repo", "/other"]],
  ["cd a && cd b && bun test", ["/repo/a", "/repo/a/b"]],
  ["pushd /work\nbun test", ["/work"]],
  ["bun test cd /other", ["/repo"]],
  ["\n\n  cd /work\n\n\tcd -- a\nbun test", ["/work", "/work/a"]],
  ["if true; then  cd /work; else\ncd /other; fi", ["/repo", "/work", "/other"]],
  ["echo 'cdrom' && bun test", ["/repo"]],
  ["git -C /other status && env CI=1 bun test -C x", ["/repo"]],
  ["cd-tool; cd /work", ["/repo", "/work"]],
  ["ls; \\cd /work", ["/repo", "/work"]],
  ["env -u CI -i bun test && ls -C", ["/repo"]],
])("%s worked in %j", (command, directories) => {
  const absolute = directories.map((directory) => resolve(directory));

  expect(commandDirectories(command, resolve("/repo"))).toEqual(absolute);
});

test.each([
  'cd "$DIR" && bun test',
  "cd $(mktemp -d) && bun test",
  "cd - && bun test",
  "cd ~/x; ls",
  "cd && ls",
  "cd>/dev/null; bun test",
  "ls; sh -c 'cd /elsewhere && bun test'",
  'timeout 60 bash -c "cd /elsewhere && bun test"',
  "ls && sh -c ' cd /elsewhere; bun test'",
  "env -C /elsewhere bun test",
  "env -iC /elsewhere bun test",
  "env --chdir=/elsewhere bun test",
  "ls; /usr/bin/env -u CI --chdir /elsewhere bun test",
  "env \\\n  -C /elsewhere bun test",
  "sh -c 'env -C /elsewhere bun test'",
  "env -S '-C /elsewhere bun test'",
])("%s doesn't say where it worked", (command) => {
  expect(commandDirectories(command, "/repo")).toBeNull();
});

/** Every form as it is read from /repo/wt: the directories where it is followed, else null. */
const FORMS: ReadonlyArray<readonly [string, string, ReadonlyArray<string> | null]> = [
  // Followed.
  ["a subshell", "(cd sub && true) && cd .. && bun test", ["", "sub", ".."]],
  [
    "a subshell for each package",
    "(cd packages/a && bun test) && (cd packages/b && bun test)",
    ["", "packages/a", "packages/b"],
  ],
  ["nested subshells", "(cd a; (cd b; ls); cd c); cd d", ["", "a", "a/b", "a/c", "d"]],
  ["a subshell in a pipeline", "(cd a && bun test) 2>&1 | tail -5; cd b", ["", "a", "b"]],
  ["a subshell in the background", "(cd a && x) & cd b && bun test", ["", "a", "b"]],
  ["-L, -P and --", "cd -P /other && cd -L /repo && cd -- wt", ["/other", "/repo", "/repo/wt"]],
  ["-e, which only bash takes", "cd -Pe /other && bun test", ["", "/other"]],
  ["a pipeline after a cd", "cd a && bun test | tail -5", ["a"]],
  ["quiet redirects", "cd a >/dev/null 2>&1 && bun test", ["a"]],
  ["an exit for a cd that fails", "cd a || exit 1\ncd b", ["a", "a/b"]],
  ["brackets in quotes", "echo ')(' \"(\" && cd a", ["", "a"]],
  ["a cd that is only text", "git commit -m 'fix; cd ..' && cd a", ["", "a"]],
  ["a comment", "# (then cd ..\ncd a", ["a"]],
  ["an escaped blank", "cd my\\ app && bun test", ["my app"]],
  ["an expansion elsewhere", 'cd a && echo "$(date) ${X} $?"', ["a"]],
  ["an absolute cd in a branch", "if x; then cd /a; else cd /b; fi; bun test", ["", "/a", "/b"]],
  ["an absolute cd in a group", "{ cd /a && x; } | tail", ["", "/a"]],
  ["a backslash double quotes keep", 'cd "/a\\b" && bun test', ["/a\\b"]],
  // Unknown.
  ["a backslash double quotes take", 'cd "/a\\$b" && bun test', null],
  ["a .. after a backslash", "cd 'a\\..' && bun test", null],
  ["a cd another shell reads out of a backslash", 'sh -c "x; \\cd .."; bun test', null],
  ["popd", "pushd sub && popd && cd .. && bun test", null],
  ["a cd in the background", "cd sub & cd .. && bun test", null],
  ["a list in the background", "cd sub && x & cd .. && bun test", null],
  ["a cd that ends a pipeline", "x | cd sub; cd ..", null],
  ["a cd that starts a pipeline", "cd sub | x; cd ..", null],
  ["a relative cd in a branch", "if x; then cd a; else cd b; fi", null],
  ["a relative cd in a condition", "if cd a; then x; fi", null],
  ["a relative cd in a loop", "for i in 1 2; do cd ..; done; bun test", null],
  ["a relative cd in a while loop", "while x; do cd ..; done", null],
  ["a relative cd in a group", "{ cd ..; }; bun test", null],
  ["a relative cd after a branch moved", "if x; then cd /repo/wt/a; fi; cd ..", null],
  ["a relative cd after ||", "x || cd sub && cd .. && bun test", null],
  ["a relative cd after one that may not run", "x && cd sub; cd .. && bun test", null],
  ["a relative cd after -e", "cd -e sub; cd .. && bun test", null],
  [".. after -P", "cd -P link && cd .. && bun test", null],
  [".. with -P", "cd -P .. && bun test", null],
  ["a .. that takes a name back", "cd gone/.. && bun test", null],
  ["another option", "cd -q a && bun test", null],
  ["two directories", "cd a b && bun test", null],
  ["a place on the stack", "pushd +1 && bun test", null],
  ["a redirect that may fail", "cd a <gone; cd ..", null],
  ["a negated cd", "! cd a; cd ..", null],
  ["cd by another name", "command cd ..; bun test", null],
  ["a quoted cd", "eval 'cd ..'; bun test", null],
  ["a cd in a pipe to a shell", "echo 'cd ..; bun test' | sh", null],
  ["a cd in a substitution", 'echo "$(cd .. && bun test)"', null],
  ["cd in a variable", "C=cd; $C ..; bun test", null],
  ["a function", "f() { cd ..; }; f; bun test", null],
  ["a function called cd", "cd() { true; }; cd /repo/wt; bun test", null],
  ["case", "case x in (x) cd ..;; esac; bun test", null],
  ["a here-document", "cd a && sh <<E\ncd ..\nE", null],
  ["symlinks followed by default", "set -P; cd link; cd ..", null],
  ["another search path", "CDPATH=/other; cd a", null],
  ["a glob", "cd a* && bun test", null],
  ["an opening bracket too many", "((cd a); (cd b; bun test)", null],
  ["a subshell left open", "(cd a; bun test", null],
  ["a closing bracket too many", "cd a); bun test", null],
  ["a quote left open", "cd a; echo '(", null],
  ["a branch closed as a loop", "if x; then cd /a; done", null],
];

test.each(FORMS)("%s", (_, command, directories) => {
  const cwd = resolve("/repo/wt");
  const absolute = directories?.map((directory) => resolve(cwd, directory)) ?? null;

  expect(commandDirectories(command, cwd)).toEqual(absolute);
});

test("a command that changes directory many times doesn't say where it worked", () => {
  expect(commandDirectories("cd a;".repeat(32), "/repo")).toHaveLength(32);
  expect(commandDirectories("cd a;".repeat(33), "/repo")).toBeNull();
});

test("a command whose own directory isn't known worked nowhere that is known", () => {
  expect(commandDirectories("bun test", "")).toBeNull();
});

test.each([
  ["cd /repo && bun test", ["/repo"]],
  ["cd /repo && cd ../other && bun test", ["/repo", "/other"]],
  ["bun test", null],
  ["cd pkg && bun test", null],
  ["cd ../repo && bun test", null],
  ["cd .. && cd repo && bun test", null],
  ["cd .. && cd /repo && bun test", null],
  ["bun lint; cd /repo; bun test", null],
  ["(cd /repo && bun lint); bun test", null],
] as const)("from an unknown start, %j worked in %j", (command, named) => {
  expect(commandDirectories(command, null)).toEqual(named?.map((path) => resolve(path)) ?? null);
});
