import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AttemptId, ConstellationRejected } from "@polaris/protocol";
import { Effect } from "effect";
import { gitText } from "../git/git.ts";
import { C, CID, report } from "../engine/constellation.testing.ts";
import { resolveClaimHead, resolveHead } from "./heads.ts";

let repo = "";

let commits: Array<string> = [];

/** 600 commits in one fast-import: enough that some 4-digit prefixes name two commits. */
beforeAll(async () => {
  repo = mkdtempSync(join(tmpdir(), "polaris-heads-"));
  await gitText(repo, ["init", "-q", "-b", "main"]);

  const stream = Array.from(
    { length: 600 },
    (_, i) =>
      `commit refs/heads/main\ncommitter T <t@example.com> ${1_700_000_000 + i} +0000\ndata 4\nc${String(i).padStart(3, "0")}\n`
  ).join("");

  await gitText(repo, ["fast-import", "--quiet"], { stdin: stream });
  commits = (await gitText(repo, ["rev-list", "main"])).split("\n");
});

afterAll(() => rmSync(repo, { recursive: true, force: true }));

const sharedPrefix = () => {
  const byPrefix = Map.groupBy(commits, (c) => c.slice(0, 4));
  const pair = [...byPrefix.values()].find((group) => group.length > 1);

  if (pair === undefined) throw new Error("No two commits share a 4-digit prefix");

  return { prefix: pair[0]!.slice(0, 4), pair };
};

test("an unambiguous short SHA expands to its commit", async () => {
  const head = commits[0]!;

  expect(await resolveHead(repo, head.slice(0, 10))).toEqual({ head });
  expect(await resolveHead(repo, head.slice(0, 10).toUpperCase())).toEqual({ head });
});

test("a prefix several commits share is ambiguous and names them", async () => {
  const { prefix, pair } = sharedPrefix();
  const resolved = await resolveHead(repo, prefix);

  expect("ambiguous" in resolved ? [...resolved.ambiguous].sort() : resolved).toEqual(
    [...pair].sort()
  );
});

test("a full SHA, a branch name or an unknown prefix is left for the decider", async () => {
  for (const value of [commits[0]!, "main", "0000000"])
    expect(await resolveHead(repo, value)).toEqual({ head: value });
});

test("an ambiguous claimed head is refused naming the candidate commits", async () => {
  const { prefix, pair } = sharedPrefix();

  const claim = (head: string) =>
    Effect.runPromise(
      resolveClaimHead(
        repo,
        C.WorkerClaim.make({
          constellationId: CID,
          attemptId: AttemptId.make("a1"),
          claim: report("main", head),
        })
      ).pipe(Effect.flip)
    );

  const refused = await claim(prefix);

  expect(refused).toBeInstanceOf(ConstellationRejected);
  expect(refused.findings[0]?.code).toBe("E-HEAD-AMBIGUOUS");

  for (const candidate of pair) expect(refused.findings[0]?.message).toContain(candidate);

  const expanded = await Effect.runPromise(
    resolveClaimHead(
      repo,
      C.WorkerClaim.make({
        constellationId: CID,
        attemptId: AttemptId.make("a1"),
        claim: report("main", pair[0]!.slice(0, 12)),
      })
    )
  );

  expect(expanded.claim.head).toBe(pair[0]!);
});
