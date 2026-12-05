/**
 * The rig's Workspace: a small scratch repository with a real open-redirect bug and a failing
 * test, so "Fix the redirect" means something to a real Harness.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const FILES = {
  "README.md": [
    "# Sign-in redirect",
    "",
    "After sign-in, `redirectTarget` sends a person back to the `next` parameter, but only to a",
    "page on this site; anything else goes to `/`. `bun test` runs the tests.",
    "",
  ].join("\n"),
  "package.json": `${JSON.stringify({ name: "sign-in-redirect", private: true, scripts: { test: "bun test" } }, null, 2)}\n`,
  "src/redirect.ts": [
    "/** Where to send a person after sign-in: a page on this site, else home. */",
    "export const redirectTarget = (next: string | null): string => {",
    '  if (next === null || next === "") return "/";',
    "",
    "  // Only paths on this site.",
    '  if (next.startsWith("/")) return next;',
    "",
    '  return "/";',
    "};",
    "",
  ].join("\n"),
  "src/redirect.test.ts": [
    'import { expect, test } from "bun:test";',
    'import { redirectTarget } from "./redirect.ts";',
    "",
    'test("keeps a page on this site", () => {',
    '  expect(redirectTarget("/settings?tab=hosts")).toBe("/settings?tab=hosts");',
    "});",
    "",
    'test("sends another site home", () => {',
    '  expect(redirectTarget("https://evil.example/phish")).toBe("/");',
    "});",
    "",
    'test("sends a protocol-relative URL home", () => {',
    '  expect(redirectTarget("//evil.example/phish")).toBe("/");',
    "});",
    "",
  ].join("\n"),
} satisfies Record<string, string>;

/** Writes the scratch repository at `repo` and commits it. */
export const writeScratchRepo = (repo: string) => {
  for (const [path, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  }

  const git = (...args: Array<string>) => Bun.spawnSync(["git", ...args], { cwd: repo });

  git("init", "-q");
  git("config", "user.email", "live-rig@example.com");
  git("config", "user.name", "Live rig");
  git("add", "-A");
  git("commit", "-qm", "A sign-in redirect");
};
