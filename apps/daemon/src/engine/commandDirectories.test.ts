import { expect, test } from "bun:test";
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
  expect(commandDirectories(command, "/repo")).toEqual(directories);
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

test("a command that changes directory many times doesn't say where it worked", () => {
  expect(commandDirectories("cd a;".repeat(32), "/repo")).toHaveLength(32);
  expect(commandDirectories("cd a;".repeat(33), "/repo")).toBeNull();
});

test("a command whose own directory isn't known worked nowhere that is known", () => {
  expect(commandDirectories("bun test", "")).toBeNull();
});
