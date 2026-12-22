import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildPackage } from "./build.ts";
import { assertCleanPinnedRepo } from "./vendor.ts";

describe("command-completion build and vendor scripts", () => {
  test("vendor.ts refuses dirty, untracked, or ignored inputs when labelling pinned commits", () => {
    const dir = mkdtempSync(join(tmpdir(), "polaris-vendor-check-"));

    const git = (args: ReadonlyArray<string>) => {
      const res = spawnSync("git", args, {
        cwd: dir,
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_AUTHOR_NAME: "Test",
          GIT_AUTHOR_EMAIL: "test@example.com",
          GIT_COMMITTER_NAME: "Test",
          GIT_COMMITTER_EMAIL: "test@example.com",
        },
      });

      if (res.status !== 0) throw new Error(res.stderr);

      return res.stdout.trim();
    };

    try {
      git(["init"]);
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "LICENSE"), "MIT License\n");
      writeFileSync(join(dir, ".gitignore"), "src/ignored.ts\n");
      writeFileSync(join(dir, "src", "git.ts"), "export default { name: 'git' };\n");
      git(["add", "."]);
      git(["commit", "-m", "initial"]);

      const head = git(["rev-parse", "HEAD"]);

      // Clean checkout at exact pinned commit succeeds.
      expect(() => assertCleanPinnedRepo(dir, head)).not.toThrow();
      expect(() =>
        assertCleanPinnedRepo(dir, "0000000000000000000000000000000000000000")
      ).toThrow();

      // Unstaged modification fails.
      writeFileSync(join(dir, "src", "git.ts"), "export default { name: 'dirty' };\n");
      expect(() => assertCleanPinnedRepo(dir, head)).toThrow(/dirty/i);

      // Staged modification fails.
      git(["add", "src/git.ts"]);
      expect(() => assertCleanPinnedRepo(dir, head)).toThrow(/dirty/i);
      git(["reset", "--hard", "HEAD"]);

      // Untracked file fails.
      writeFileSync(join(dir, "src", "extra.ts"), "export default {};\n");
      expect(() => assertCleanPinnedRepo(dir, head)).toThrow(/dirty/i);
      rmSync(join(dir, "src", "extra.ts"));

      // Gitignored file under src/ fails.
      writeFileSync(join(dir, "src", "ignored.ts"), "export default {};\n");
      expect(() => assertCleanPinnedRepo(dir, head)).toThrow(/ignored/i);
      rmSync(join(dir, "src", "ignored.ts"));

      expect(() => assertCleanPinnedRepo(dir, head)).not.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("build.ts ships the verbatim MIT notice and legal banner in dist/", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "polaris-cc-dist-"));

    try {
      const summary = await buildPackage(outDir);
      const vendorLicense = readFileSync(join(import.meta.dir, "..", "vendor", "LICENSE"), "utf8");
      const distLicense = readFileSync(summary.licensePath, "utf8");
      const entryText = readFileSync(join(outDir, "index.js"), "utf8");

      expect(distLicense).toBe(vendorLicense);
      expect(distLicense).toContain("MIT License");
      expect(distLicense).toContain("Hercules Labs Inc.");
      expect(entryText).toContain("LICENSE.withfig");
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 30_000);
});
