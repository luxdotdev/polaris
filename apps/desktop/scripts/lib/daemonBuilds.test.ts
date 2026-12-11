import { expect, test } from "bun:test";
import { daemonTargets } from "./daemonBuilds.ts";

test("a Mac builds every target", () => {
  expect(daemonTargets("darwin")).toEqual([]);
});

test.each(["win32", "linux"])("%s names its targets and leaves darwin out", (platform) => {
  const targets = daemonTargets(platform);

  expect(targets).toContain("windows-x64");
  expect(targets).toContain("linux-x64");
  expect(targets.filter((target) => target.startsWith("darwin"))).toEqual([]);
});
