import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Inspection, SessionId } from "@polaris/protocol";
import { Effect } from "effect";
import { AT } from "../../engine/constellation.testing.ts";
import { gitText } from "../../git/git.ts";
import {
  commitAll,
  HEAVY_GIT_MS,
  makeRepo,
  removeTempDirSettled,
  write,
} from "../../git/testing.ts";
import { InspectionCheckouts } from "./checkout.ts";

const pending = (head: string, id: string) =>
  Inspection.make({
    id,
    sessionId: SessionId.make(`${id}:inspector`),
    head,
    accept: false,
    state: "pending",
    reason: null,
    startedAt: AT,
    endedAt: null,
  });

test(
  "an Inspection stays on its claimed head when the author reuses its worktree for a new Attempt",
  async () => {
    const repo = await makeRepo({ "README.md": "base\n" });
    const author = `${repo}.worktrees/author`;

    try {
      await gitText(repo, ["worktree", "add", "--quiet", "-b", "author", author]);
      write(author, "README.md", "first Claim\n");
      const first = await commitAll(author, "first Claim");
      const inspection = pending(first, "c1:1:inspection");
      const service = await Effect.runPromise(InspectionCheckouts);
      const review = await Effect.runPromise(service.open(repo, inspection));

      expect(review).not.toBe(author);
      expect(await gitText(review, ["branch", "--show-current"])).toBe("");

      write(author, "README.md", "replacement Claim\n");
      const replacement = await commitAll(author, "replacement Claim");

      const next = await Effect.runPromise(
        service.open(repo, pending(replacement, "c1:2:inspection"))
      );

      expect(next).not.toBe(review);
      expect(await gitText(next, ["rev-parse", "HEAD"])).toBe(replacement);
      expect(await gitText(review, ["rev-parse", "HEAD"])).toBe(first);
      expect(readFileSync(join(review, "README.md"), "utf8")).toBe("first Claim\n");

      await Effect.runPromise(service.release(repo, review, inspection.sessionId));
      expect(existsSync(review)).toBe(false);
      expect(await gitText(author, ["rev-parse", "HEAD"])).toBe(replacement);
      expect(existsSync(next)).toBe(true);
    } finally {
      await removeTempDirSettled(`${repo}.worktrees`);
      await removeTempDirSettled(repo);
    }
  },
  HEAVY_GIT_MS
);
