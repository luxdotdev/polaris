import { describe, expect, test } from "bun:test";
import { workspacePath } from "./paths.ts";

describe("a report's location in the Workspace, whatever Host wrote the report or reads it", () => {
  test.each([
    [
      "a relative URI under a base with no drive",
      "src/files.ts",
      "file:///repo/",
      "/repo",
      "src/files.ts",
    ],
    ["an escaped relative URI", "src%20x/a.ts", null, "/w", "src x/a.ts"],
    ["a POSIX file URI inside the root", "file:///w/src/a.ts", null, "/w", "src/a.ts"],
    ["a POSIX file URI outside the root", "file:///etc/a.ts", null, "/w", "/etc/a.ts"],
    ["a drive URI inside a Windows root", "file:///C:/w/src/a.ts", null, "C:\\w", "src/a.ts"],
    [
      "a lower-case drive and backslashes under a base",
      "src\\a.ts",
      "file:///c:/w/",
      "C:\\w",
      "src/a.ts",
    ],
    ["a drive URI on another drive", "file:///D:/other/a.ts", null, "C:\\w", "D:/other/a.ts"],
    ["a Windows path given as is", "C:\\w\\lib\\b.ts", null, "C:\\w", "lib/b.ts"],
    ["a UNC file URI", "file://server/share/a.ts", null, "C:\\w", "//server/share/a.ts"],
  ])("%s", (_, uri, base, root, expected) => {
    expect(workspacePath(uri, base, root)).toBe(expected);
  });
});
