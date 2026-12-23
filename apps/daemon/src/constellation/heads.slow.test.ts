import { beforeAll, expect, test } from "bun:test";
import { closeSync, constants, openSync } from "node:fs";
import { join } from "node:path";
import { AttemptId, ConstellationRejected } from "@polaris/protocol";
import { Deferred, type Duration, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { gitText } from "../git/git.ts";
import { C, CID, report } from "../engine/constellation.testing.ts";
import { HEAVY_GIT_MS, suiteTempDir, tempDir } from "../git/testing.ts";
import { posixTest } from "../platform/testing.ts";
import { HeadLookup, resolveClaimHead, resolveHead } from "./heads.ts";

const temp = suiteTempDir("polaris-heads-");

let repo = "";

let commits: Array<string> = [];

/** 600 commits in one fast-import: enough that some 4-digit prefixes name two commits. */
beforeAll(async () => {
  repo = temp();
  await gitText(repo, ["init", "-q", "-b", "main", "--object-format=sha1"]);

  const stream = Array.from(
    { length: 600 },
    (_, i) =>
      `commit refs/heads/main\ncommitter T <t@example.com> ${1_700_000_000 + i} +0000\ndata 4\nc${String(i).padStart(3, "0")}\n`
  ).join("");

  await gitText(repo, ["fast-import", "--quiet"], { stdin: stream });
  commits = (await gitText(repo, ["rev-list", "main"])).split("\n");
}, HEAVY_GIT_MS);

const resolve = (value: string) => Effect.runPromise(resolveHead(repo, value, HEAVY_GIT_MS));

const claimAt = (worktree: string, head: string, deadline: Duration.Input = HEAVY_GIT_MS) =>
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

test(
  "an unambiguous short SHA expands to its commit",
  async () => {
    const head = commits[0]!;

    expect(await resolve(head.slice(0, 10))).toEqual({ head });
    expect(await resolve(head.slice(0, 10).toUpperCase())).toEqual({ head });
  },
  HEAVY_GIT_MS
);

test(
  "a prefix several commits share is ambiguous and names them",
  async () => {
    const { prefix, pair } = sharedPrefix();
    const resolved = await resolve(prefix);

    expect("ambiguous" in resolved ? [...resolved.ambiguous].sort() : resolved).toEqual(
      [...pair].sort()
    );
  },
  HEAVY_GIT_MS
);

test("a full SHA, a branch name or an unknown prefix is left for the decider", async () => {
  const lookups: Array<string> = [];
  const values = ["1".repeat(40), "2".repeat(64), "main", "abcd123"];

  const results = await Effect.runPromise(
    Effect.forEach(values, (value) => resolveHead(repo, value, HEAVY_GIT_MS)).pipe(
      Effect.provideService(HeadLookup, (_cwd, prefix) => {
        lookups.push(prefix);

        return Promise.resolve([]);
      })
    )
  );

  expect(results).toEqual(values.map((head) => ({ head })));
  expect(lookups).toEqual(["abcd123"]);
});

test(
  "an ambiguous claimed head is refused naming the candidate commits",
  async () => {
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
  },
  HEAVY_GIT_MS
);

test(
  "a stalled head lookup is refused by its deadline and aborted",
  async () => {
    const refused = await Effect.runPromise(
      Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        const stopped = yield* Deferred.make<void>();

        const lookup = yield* claimAt(repo, "abcd123", "300 millis").pipe(
          Effect.provideService(
            HeadLookup,
            (_cwd, _prefix, signal) =>
              new Promise((resolve) => {
                signal.addEventListener(
                  "abort",
                  () => {
                    Deferred.doneUnsafe(stopped, Effect.void);
                    resolve([]);
                  },
                  { once: true }
                );
                Deferred.doneUnsafe(started, Effect.void);
              })
          ),
          Effect.flip,
          Effect.forkChild
        );

        yield* Deferred.await(started);
        yield* TestClock.adjust("300 millis");
        const refused = yield* Fiber.join(lookup);
        expect(yield* Deferred.isDone(stopped)).toBe(true);

        return refused;
      }).pipe(Effect.provide(TestClock.layer()))
    );

    expect(refused.findings[0]?.code).toBe("E-HEAD-TIMEOUT");
    expect(refused.findings[0]?.fix).toContain("git rev-parse HEAD");
  },
  HEAVY_GIT_MS
);

const holdAlternatesOpen = (fifo: string) =>
  Effect.acquireRelease(
    Effect.sync(() =>
      Bun.spawn(
        [
          "/bin/sh",
          "-c",
          'exec 3>"$1"; printf ready; exec 1>&-; IFS= read -r done',
          "fixture",
          fifo,
        ],
        {
          stdin: "pipe",
          stdout: "pipe",
          stderr: "inherit",
        }
      )
    ),
    (writer) =>
      Effect.promise(async () => {
        writer.kill("SIGKILL");
        await writer.exited;
      })
  );

posixTest("a FIFO to stall git on")(
  "a head lookup deadline ends the Git process that reached the stall",
  async () => {
    const stalled = tempDir("polaris-heads-stall-");
    await gitText(stalled, ["init", "-q"]);
    const fifo = join(stalled, ".git", "objects", "info", "alternates");
    expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0);

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const lookup = yield* claimAt(stalled, "abcd123", "300 millis").pipe(
            Effect.flip,
            Effect.forkChild
          );

          const writer = yield* holdAlternatesOpen(fifo);
          const ready = yield* Effect.promise(() => new Response(writer.stdout).text());
          expect(ready).toBe("ready");

          yield* TestClock.adjust("300 millis");
          const refused = yield* Fiber.join(lookup);
          expect(refused.findings[0]?.code).toBe("E-HEAD-TIMEOUT");
          // The writer still holds the FIFO open; with Git gone it has no reader.
          expect(() =>
            closeSync(openSync(fifo, constants.O_WRONLY | constants.O_NONBLOCK))
          ).toThrow(/ENXIO/);
        })
      ).pipe(Effect.provide(TestClock.layer()))
    );
  },
  HEAVY_GIT_MS
);
