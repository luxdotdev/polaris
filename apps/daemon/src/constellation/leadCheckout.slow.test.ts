import { expect, test } from "bun:test";
import { existsSync, readFileSync, renameSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { Attempt, Constellation, ConstellationSettings } from "@polaris/protocol";
import { Effect, Layer, Struct } from "effect";
import { gitText } from "../git/git.ts";
import { commitAll, HEAVY_GIT_MS, makeRepo, removeTempDirSettled, write } from "../git/testing.ts";
import { AT, CID, HOST, LEAD, WS, draft, report } from "../engine/constellation.testing.ts";
import { leadWorktreePath } from "./leadCheckout.ts";
import { TransferStorage } from "./transfers/storage.ts";
import { ConstellationWorktrees } from "./worktrees.ts";

/** A Lead repository with lead branch `integration` and a worker branch `polaris/A` off it. */
const setup = async () => {
  const root = await makeRepo({ "README.md": "hello\n" });
  await gitText(root, ["branch", "integration"]);
  await gitText(root, ["checkout", "-q", "-b", "polaris/A", "integration"]);
  write(root, "work.txt", "worker\n");
  const head = await commitAll(root, "worker");
  await gitText(root, ["checkout", "-q", "main"]);

  const attempt = Attempt.make(
    Struct.assign(draft(), { state: "review" as const, claim: report("polaris/A", head) })
  );

  const graph = Constellation.make({
    id: CID,
    hostId: HOST,
    leadSessionId: LEAD,
    leadBranch: "integration",
    workspaceId: WS,
    name: "test",
    state: "running",
    revision: 1,
    settings: ConstellationSettings.make({}),
    tasks: [],
    attempts: [attempt],
    pendingNotifications: [],
    createdAt: AT,
    updatedAt: AT,
  });

  return { root, head, attempt, graph };
};

const run = <T, E>(program: Effect.Effect<T, E, ConstellationWorktrees>) =>
  Effect.runPromise(
    program.pipe(
      Effect.match({ onFailure: (error) => ({ error }), onSuccess: (ok) => ({ ok }) }),
      Effect.provide(
        ConstellationWorktrees.layer.pipe(Layer.provide(TransferStorage.layer(":memory:")))
      )
    )
  );

const withRepo = (body: (s: Awaited<ReturnType<typeof setup>>) => Promise<void>) => async () => {
  const s = await setup();

  try {
    await body(s);
  } finally {
    await removeTempDirSettled(s.root);
    await removeTempDirSettled(`${s.root}.worktrees`);
  }
};

test(
  "accept while the Workspace root is on another branch leaves the root untouched and lands on the lead branch",
  withRepo(async (s) => {
    await gitText(s.root, ["checkout", "-q", "-b", "someone-else"]);
    write(s.root, "README.md", "another session's edit\n");
    const rootHead = await gitText(s.root, ["rev-parse", "HEAD"]);

    const result = await run(
      Effect.gen(function* () {
        return yield* (yield* ConstellationWorktrees).mergeClaim(
          s.graph,
          s.attempt,
          s.root,
          s.head
        );
      })
    );

    expect(result).toEqual({ ok: { merged: true, leadHead: s.head, findings: [] } });
    expect(await gitText(s.root, ["rev-parse", "refs/heads/integration"])).toBe(s.head);
    expect(await gitText(s.root, ["branch", "--show-current"])).toBe("someone-else");
    expect(await gitText(s.root, ["rev-parse", "HEAD"])).toBe(rootHead);
    expect(readFileSync(join(s.root, "README.md"), "utf8")).toBe("another session's edit\n");
    expect(existsSync(join(s.root, "work.txt"))).toBe(false);

    const lead = leadWorktreePath(s.root, CID);
    expect(await gitText(lead, ["branch", "--show-current"])).toBe("integration");

    // The Gate verifies the integrated work, not the root's branch.
    const gate = await run(
      Effect.gen(function* () {
        return yield* (yield* ConstellationWorktrees).gate(s.graph, s.root);
      })
    );

    expect(gate).toMatchObject({ ok: { worktree: lead, branch: "integration", base: s.head } });
  }),
  HEAVY_GIT_MS
);

/** Polaris's lead worktree replaced by a symlink to another clone that has the claimed commit. */
const swappedLeadWorktree = (detached: boolean) =>
  withRepo(async (s) => {
    const lead = leadWorktreePath(s.root, CID);
    const clone = `${s.root}-clone`;
    const moved = `${s.root}-moved`;

    const worktrees = <T, E>(use: (w: ConstellationWorktrees["Service"]) => Effect.Effect<T, E>) =>
      run(
        Effect.gen(function* () {
          return yield* use(yield* ConstellationWorktrees);
        })
      );

    try {
      expect(await worktrees((w) => w.gate(s.graph, s.root))).toMatchObject({
        ok: { worktree: lead },
      });

      // Off the lead branch, Accept would switch the worktree back before merging.
      if (detached) await gitText(lead, ["checkout", "-q", "--detach"]);

      await gitText(s.root, ["clone", "-q", "--branch", "main", s.root, clone]);
      await gitText(clone, ["fetch", "-q", "origin", "polaris/A", "integration:integration"]);
      const before = await gitText(clone, ["rev-parse", "HEAD"]);
      renameSync(lead, moved);
      symlinkSync(clone, lead, "junction");

      const accept = await worktrees((w) => w.mergeClaim(s.graph, s.attempt, s.root, s.head));

      expect(accept).toMatchObject({ error: { code: "E-LEAD-CHECKOUT" } });
      expect(await worktrees((w) => w.gate(s.graph, s.root))).toMatchObject({
        error: { code: "E-LEAD-CHECKOUT" },
      });
      expect(await gitText(clone, ["rev-parse", "HEAD"])).toBe(before);
      expect(await gitText(clone, ["branch", "--show-current"])).toBe("main");
      expect(existsSync(join(clone, "work.txt"))).toBe(false);
      expect(await gitText(s.root, ["rev-parse", "refs/heads/integration"])).not.toBe(s.head);
    } finally {
      await removeTempDirSettled(clone);
      await removeTempDirSettled(moved);
    }
  });

test(
  "a lead worktree swapped for a symlink to another clone refuses Accept and a Gate; the clone is untouched",
  swappedLeadWorktree(false),
  HEAVY_GIT_MS
);

test(
  "a swapped lead worktree that is off the lead branch is not switched back inside the other clone",
  swappedLeadWorktree(true),
  HEAVY_GIT_MS
);

test(
  "a checkout already on the lead branch takes the merge there, without a second worktree",
  withRepo(async (s) => {
    await gitText(s.root, ["checkout", "-q", "integration"]);

    const result = await run(
      Effect.gen(function* () {
        return yield* (yield* ConstellationWorktrees).mergeClaim(
          s.graph,
          s.attempt,
          s.root,
          s.head
        );
      })
    );

    expect(result).toEqual({ ok: { merged: true, leadHead: s.head, findings: [] } });
    expect(readFileSync(join(s.root, "work.txt"), "utf8")).toBe("worker\n");
    expect(existsSync(leadWorktreePath(s.root, CID))).toBe(false);
  }),
  HEAVY_GIT_MS
);

test(
  "a deleted lead branch refuses the merge and touches nothing",
  withRepo(async (s) => {
    await gitText(s.root, ["branch", "-D", "integration"]);
    const before = await gitText(s.root, ["rev-parse", "HEAD"]);

    const result = await run(
      Effect.gen(function* () {
        return yield* (yield* ConstellationWorktrees).mergeClaim(
          s.graph,
          s.attempt,
          s.root,
          s.head
        );
      })
    );

    expect(result).toMatchObject({ error: { code: "E-LEAD-BRANCH" } });
    expect(await gitText(s.root, ["rev-parse", "HEAD"])).toBe(before);
    expect(existsSync(leadWorktreePath(s.root, CID))).toBe(false);
  }),
  HEAVY_GIT_MS
);

test(
  "a lead branch checked out in another session's worktree refuses the merge and leaves it alone",
  withRepo(async (s) => {
    const other = `${s.root}.worktrees/someone-else`;
    await gitText(s.root, ["worktree", "add", "-q", other, "integration"]);
    const before = await gitText(other, ["rev-parse", "HEAD"]);

    const result = await run(
      Effect.gen(function* () {
        return yield* (yield* ConstellationWorktrees).mergeClaim(
          s.graph,
          s.attempt,
          s.root,
          s.head
        );
      })
    );

    expect(result).toMatchObject({ error: { code: "E-LEAD-BRANCH-BUSY" } });
    expect(await gitText(other, ["rev-parse", "HEAD"])).toBe(before);
    expect(existsSync(join(other, "work.txt"))).toBe(false);
  }),
  HEAVY_GIT_MS
);
