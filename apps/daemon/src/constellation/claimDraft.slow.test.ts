import { expect, test } from "bun:test";
import { Effect } from "effect";
import { gitText } from "../git/git.ts";
import { HEAVY_GIT_MS, newTempDir, removeTempDirSettled } from "../git/testing.ts";
import { claimCommits } from "./claimDraft.ts";

test(
  "a claim's commits are the ones on head its base lacks, oldest first",
  async () => {
    const dir = newTempDir("claim-commits-");

    try {
      const git = (...args: Array<string>) => gitText(dir, args);

      const commit = (subject: string) =>
        git("commit", "-q", "--allow-empty", "--no-gpg-sign", "-m", subject);

      await git("init", "-q", "-b", "main");
      await git("config", "user.email", "worker@example.com");
      await git("config", "user.name", "Worker");
      await commit("base");
      const base = await git("rev-parse", "HEAD");
      await commit("one (ENG-1)");
      await commit("two (ENG-1)");
      const head = await git("rev-parse", "--short", "HEAD");

      const commits = await Effect.runPromise(claimCommits(dir, base, head));

      expect(commits.map((line) => line.replace(/^[0-9a-f]+ /, ""))).toEqual([
        "one (ENG-1)",
        "two (ENG-1)",
      ]);

      const missing = await Effect.runPromise(
        Effect.flip(claimCommits(dir, base, "refs/heads/no-such-claim"))
      );

      expect(missing.findings.map((f) => f.code)).toEqual(["E-CLAIM-COMMITS"]);
    } finally {
      await removeTempDirSettled(dir);
    }
  },
  HEAVY_GIT_MS
);
