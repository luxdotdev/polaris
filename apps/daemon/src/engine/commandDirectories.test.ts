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
])("%s worked in %j", (command, directories) => {
  expect(commandDirectories(command, "/repo")).toEqual(directories);
});

test.each([
  'cd "$DIR" && bun test',
  "cd $(mktemp -d) && bun test",
  "cd - && bun test",
  "cd ~/x; ls",
  "cd && ls",
])("%s doesn't say where it worked", (command) => {
  expect(commandDirectories(command, "/repo")).toBeNull();
});

test("a command whose own directory isn't known worked nowhere that is known", () => {
  expect(commandDirectories("bun test", "")).toBeNull();
});
