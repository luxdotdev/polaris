import { afterAll, beforeAll, expect, test } from "bun:test";
import { constants, mkdtempSync, openSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AttemptId, ConstellationRejected } from "@polaris/protocol";
import { type Duration, Effect } from "effect";
import { TestClock } from "effect/testing";
import { gitText } from "../git/git.ts";
import { C, CID, report } from "../engine/constellation.testing.ts";
import { posixTest } from "../platform/testing.ts";
import { resolveClaimHead, resolveHead } from "./heads.ts";

let repo = "";

let commits: Array<string> = [];

/** 600 commits in one fast-import: enough that some 4-digit prefixes name two commits. */
beforeAll(async () => {
  repo = mkdtempSync(join(tmpdir(), "polaris-heads-"));
  await gitText(repo, ["init", "-q", "-b", "main", "--object-format=sha1"]);

  const stream = Array.from(
    { length: 600 },
    (_, i) =>
      `commit refs/heads/main\ncommitter T <t@example.com> ${1_700_000_000 + i} +0000\ndata 4\nc${String(i).padStart(3, "0")}\n`
  ).join("");

  await gitText(repo, ["fast-import", "--quiet"], { stdin: stream });
  commits = (await gitText(repo, ["rev-list", "main"])).split("\n");
});

afterAll(() => rmSync(repo, { recursive: true, force: true }));

const resolve = (value: string) => Effect.runPromise(resolveHead(repo, value));

const claimAt = (worktree: string, head: string, deadline?: Duration.Input) =>
  resolveClaimHead(
    worktree,
    C.WorkerClaim.make({
      constellationId: CID,
      attemptId: AttemptId.make("a1"),
      claim: report("main", head),
    }),
    undefined,
    deadline
  );

const sharedPrefix = () => {
  const byPrefix = Map.groupBy(commits, (c) => c.slice(0, 4));
  const pair = [...byPrefix.values()].find((group) => group.length > 1);

  if (pair === undefined) throw new Error("No two commits share a 4-digit prefix");

  return { prefix: pair[0]!.slice(0, 4), pair };
};

test("an unambiguous short SHA expands to its commit", async () => {
  const head = commits[0]!;

  expect(await resolve(head.slice(0, 10))).toEqual({ head });
  expect(await resolve(head.slice(0, 10).toUpperCase())).toEqual({ head });
});

test("a prefix several commits share is ambiguous and names them", async () => {
  const { prefix, pair } = sharedPrefix();
  const resolved = await resolve(prefix);

  expect("ambiguous" in resolved ? [...resolved.ambiguous].sort() : resolved).toEqual(
    [...pair].sort()
  );
});

test("a full SHA, a branch name or an unknown prefix is left for the decider", async () => {
  for (const value of [commits[0]!, "main", "0000000"])
    expect(await resolve(value)).toEqual({ head: value });
});

test("an ambiguous claimed head is refused naming the candidate commits", async () => {
  const { prefix, pair } = sharedPrefix();

  const refused = await Effect.runPromise(
    claimAt(repo, prefix).pipe(Effect.flip, Effect.provide(TestClock.layer()))
  );

  expect(refused).toBeInstanceOf(ConstellationRejected);
  expect(refused.findings[0]?.code).toBe("E-HEAD-AMBIGUOUS");

  for (const candidate of pair) expect(refused.findings[0]?.message).toContain(candidate);

  const expanded = await Effect.runPromise(
    claimAt(repo, pair[0]!.slice(0, 12)).pipe(Effect.provide(TestClock.layer()))
  );

  expect(expanded.claim.head).toBe(pair[0]!);
});

posixTest("a FIFO to stall git on")(
  "a lookup that stalls is refused by its deadline and its git is killed",
  async () => {
    const stalled = mkdtempSync(join(tmpdir(), "polaris-heads-stall-"));

    try {
      await gitText(stalled, ["init", "-q"]);
      // git blocks opening a FIFO for its object alternates until a writer comes: a real stall.
      const fifo = join(stalled, ".git", "objects", "info", "alternates");

      expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0);

      const started = performance.now();

      const refused = await Effect.runPromise(
        claimAt(stalled, "abcd123", "300 millis").pipe(Effect.flip)
      );

      expect(refused.findings[0]?.code).toBe("E-HEAD-TIMEOUT");
      expect(refused.findings[0]?.fix).toContain("git rev-parse HEAD");
      expect(performance.now() - started).toBeLessThan(3_000);
      // With no git left reading the FIFO, a non-blocking writer cannot open it.
      expect(() => openSync(fifo, constants.O_WRONLY | constants.O_NONBLOCK)).toThrow(/ENXIO/);
    } finally {
      rmSync(stalled, { recursive: true, force: true });
    }
  }
);
