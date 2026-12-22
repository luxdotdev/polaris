import { expect, test } from "bun:test";
import { existsSync, readFileSync, renameSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  Attempt,
  Constellation,
  ConstellationSettings,
  ConstellationTransferError,
} from "@polaris/protocol";
import { Effect, Layer, Struct } from "effect";
import { decideConstellation } from "../../engine/constellation.ts";
import {
  AT,
  C,
  CID,
  HOST,
  LEAD,
  WS,
  ctx,
  draft,
  foldDecision,
  report,
} from "../../engine/constellation.testing.ts";
import { gitText } from "../../git/git.ts";
import { commitAll, makeRepo, removeTempDir, write } from "../../git/testing.ts";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { ConstellationEvent } from "@polaris/protocol";
import { graphData } from "../data.ts";
import { leadPathOf, leadWorktreePath, verifiedLeadPath } from "../leadCheckout.ts";
import { ConstellationWorktrees } from "../worktrees.ts";
import { leadTarget, type RetargetCaller, type RetargetRequest } from "./retarget.ts";
import { TransferStorage } from "./storage.ts";

const GIT_WORK_MS = 20_000;

/** A Lead repository on `main`, its lead branch, with a worker branch `polaris/A` in review. */
const setup = async () => {
  const root = await makeRepo({ "README.md": "hello\n" });
  await gitText(root, ["checkout", "-q", "-b", "polaris/A"]);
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
    leadBranch: "main",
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

  const record = foldDecision(undefined, [
    ConstellationEvent.cases.ConstellationStarted.make({
      constellationId: CID,
      revision: 1,
      constellation: graph,
    }),
  ]);

  return { root, head, attempt, record };
};

type Fixture = Awaited<ReturnType<typeof setup>>;

const withRepo = (body: (s: Fixture) => Promise<void>) => async () => {
  const s = await setup();

  try {
    await body(s);
  } finally {
    removeTempDir(s.root);
    removeTempDir(`${s.root}.worktrees`);
    removeTempDir(`${s.root}-other`);
    removeTempDir(`${s.root}-other.worktrees`);
    removeTempDir(`${s.root}-moved`);
    removeTempDir(`${s.root}-clone`);
  }
};

const USER: RetargetCaller = { kind: "user" };

/** The Lead, whose session started in the repository's root checkout. */
const lead = (s: Fixture): RetargetCaller => ({ kind: "lead", checkout: s.root });

const refusedWith = async (s: Fixture, request: RetargetRequest, by = lead(s)) => {
  const target = await leadTarget(s.record.graph, s.root, request, by);

  if (!(target instanceof Error)) throw new Error("the retarget was not refused");

  return target;
};

/** The Lead's retarget as the Daemon decides it: git read first, then the decider and the fold. */
const retarget = async (
  s: Fixture,
  record: ConstellationRecord,
  request: RetargetRequest,
  by = lead(s)
) => {
  const target = await leadTarget(record.graph, s.root, request, by);

  if (target instanceof Error) throw target;

  const decision = decideConstellation(
    record,
    C.Retarget.make({ constellationId: CID, ...request }),
    ctx({
      binding: by.kind === "user" ? { kind: "user" } : { kind: "session", sessionId: LEAD },
      leadTarget: target,
    })
  );

  if (decision.rejection !== null) throw new Error(JSON.stringify(decision.rejection.findings));

  return { record: foldDecision(record, decision.events), events: decision.events, target };
};

/** Accept's merge of the claimed head, into wherever the graph's lead target points. */
const accept = (s: Fixture, record: ConstellationRecord) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const leadPath = yield* Effect.promise(() => verifiedLeadPath(record.graph, s.root));

      if (leadPath === undefined) return yield* Effect.die("the fixture has a lead checkout");

      if (leadPath instanceof ConstellationTransferError) return yield* leadPath;

      return yield* (yield* ConstellationWorktrees).mergeClaim(
        record.graph,
        s.attempt,
        leadPath,
        s.head
      );
    }).pipe(
      Effect.match({ onFailure: (error) => ({ error }), onSuccess: (ok) => ({ ok }) }),
      Effect.provide(
        ConstellationWorktrees.layer.pipe(Layer.provide(TransferStorage.layer(":memory:")))
      )
    )
  );

const rev = (root: string, ref: string) => gitText(root, ["rev-parse", ref]);

test(
  "after a retarget to another branch, Accept merges there and the old lead branch stays put",
  withRepo(async (s) => {
    const main = await rev(s.root, "refs/heads/main");
    await gitText(s.root, ["branch", "feature"]);

    const next = await retarget(s, s.record, { branch: "feature", checkout: null });

    expect(next.record.graph.leadBranch).toBe("feature");
    expect(await accept(s, next.record)).toMatchObject({ ok: { merged: true, leadHead: s.head } });
    expect(await rev(s.root, "refs/heads/feature")).toBe(s.head);
    expect(await rev(s.root, "refs/heads/main")).toBe(main);
    expect(await gitText(s.root, ["branch", "--show-current"])).toBe("main");
  }),
  GIT_WORK_MS
);

test(
  "a dirty lead checkout refuses Accept with its files and no stash; a retarget merges without touching them",
  withRepo(async (s) => {
    write(s.root, "README.md", "the owner's edit\n");
    write(s.root, "lead.txt", "staged by the owner\n");
    await gitText(s.root, ["add", "lead.txt"]);

    const dirty = await accept(s, s.record);

    expect(dirty).toMatchObject({ error: { code: "E-LEAD-DIRTY" } });
    expect("error" in dirty && dirty.error.message).toContain("README.md, lead.txt");
    expect("error" in dirty && dirty.error.fix).toContain("Never stash");
    expect("error" in dirty && dirty.error.fix).toContain("call retarget");
    expect("error" in dirty && dirty.error.fix).not.toMatch(/commit or stash/i);

    await gitText(s.root, ["branch", "landing", "main"]);
    const next = await retarget(s, s.record, { branch: "landing", checkout: null });

    expect(await accept(s, next.record)).toMatchObject({ ok: { merged: true } });
    expect(await rev(s.root, "refs/heads/landing")).toBe(s.head);
    expect(readFileSync(join(s.root, "README.md"), "utf8")).toBe("the owner's edit\n");
    expect(await gitText(s.root, ["diff", "--cached", "--name-only"])).toBe("lead.txt");
    expect(await gitText(s.root, ["stash", "list"])).toBe("");
    expect(existsSync(join(leadWorktreePath(s.root, CID), "work.txt"))).toBe(true);
  }),
  GIT_WORK_MS
);

test(
  "the user's retarget to a checkout alone takes the branch it is on, and Accept merges in that checkout",
  withRepo(async (s) => {
    const other = `${s.root}-other`;
    await gitText(s.root, ["worktree", "add", "-q", "-b", "integration", other, "main"]);

    const busy = await refusedWith(s, { branch: "integration", checkout: null });

    expect(busy.code).toBe("E-LEAD-BRANCH-BUSY");
    expect(busy.fix).toContain("Choose another branch, or ask the user");

    const next = await retarget(s, s.record, { branch: null, checkout: other }, USER);

    expect(next.record.graph).toMatchObject({ leadBranch: "integration" });
    expect(leadPathOf(next.record.graph, s.root)).toBe(next.target.checkout ?? "");
    expect(await accept(s, next.record)).toMatchObject({ ok: { merged: true, leadHead: s.head } });
    expect(readFileSync(join(other, "work.txt"), "utf8")).toBe("worker\n");
    expect(existsSync(join(s.root, "work.txt"))).toBe(false);
    expect(existsSync(leadWorktreePath(other, CID))).toBe(false);

    // The same target again records nothing.
    expect(
      (await retarget(s, next.record, { branch: null, checkout: other }, USER)).events
    ).toEqual([]);
  }),
  GIT_WORK_MS
);

test(
  "the Lead may retarget the checkout only to the one it started in; another needs the user",
  withRepo(async (s) => {
    const other = `${s.root}-other`;
    await gitText(s.root, ["worktree", "add", "-q", "-b", "integration", other, "main"]);

    for (const request of [
      { branch: null, checkout: other },
      { branch: "integration", checkout: other },
    ]) {
      const foreign = await refusedWith(s, request);

      expect(foreign.code).toBe("E-RETARGET-CHECKOUT");
      expect(foreign.message).toContain("only the user may point Accepts at it");
      expect(foreign.fix).toContain("Retarget the branch instead");
      expect(foreign.fix).toContain("ask the user");
    }

    // A Lead whose session's checkout can't be read owns none.
    expect(
      (
        await refusedWith(
          s,
          { branch: null, checkout: other },
          { kind: "lead", checkout: undefined }
        )
      ).code
    ).toBe("E-RETARGET-CHECKOUT");

    const byUser = await retarget(s, s.record, { branch: null, checkout: other }, USER);

    expect(byUser.record.graph).toMatchObject({ leadBranch: "integration" });
    expect(leadPathOf(byUser.record.graph, s.root)).toBe(byUser.target.checkout ?? "");

    // Back to its own checkout, the Lead needs no one.
    const home = await retarget(s, byUser.record, { branch: null, checkout: s.root });

    expect(home.record.graph.leadBranch).toBe("main");
    expect(await accept(s, home.record)).toMatchObject({ ok: { merged: true } });
    expect(readFileSync(join(s.root, "work.txt"), "utf8")).toBe("worker\n");
    expect(existsSync(join(other, "work.txt"))).toBe(false);
  }),
  GIT_WORK_MS
);

test(
  "a recorded checkout swapped for a symlink to another clone is refused at Accept and at retarget; the clone is untouched",
  withRepo(async (s) => {
    const other = `${s.root}-other`;
    const clone = `${s.root}-clone`;
    await gitText(s.root, ["worktree", "add", "-q", "-b", "integration", other, "main"]);

    const next = await retarget(s, s.record, { branch: null, checkout: other }, USER);

    // Another clone with the same branch and the claimed commit, put where the checkout was.
    await gitText(s.root, ["clone", "-q", "--branch", "integration", s.root, clone]);
    await gitText(clone, ["fetch", "-q", "origin", "polaris/A"]);
    const before = await rev(clone, "HEAD");
    renameSync(other, `${s.root}-moved`);
    symlinkSync(clone, other, process.platform === "win32" ? "junction" : "dir");

    const swapped = await accept(s, next.record);

    expect(swapped).toMatchObject({ error: { code: "E-LEAD-CHECKOUT" } });
    expect("error" in swapped && swapped.error.message).toContain(
      "is not a checkout of the Lead's repository"
    );
    expect(await rev(clone, "HEAD")).toBe(before);
    expect(existsSync(join(clone, "work.txt"))).toBe(false);
    expect(await rev(s.root, "refs/heads/integration")).not.toBe(s.head);

    // Naming the swapped path again is refused too, for the user as for the Lead.
    expect((await refusedWith(s, { branch: null, checkout: other }, USER)).code).toBe(
      "E-RETARGET-CHECKOUT"
    );
    expect((await refusedWith(s, { branch: null, checkout: clone }, USER)).code).toBe(
      "E-RETARGET-CHECKOUT"
    );

    // A branch alone would keep the swapped checkout: refused until the checkout is named again.
    const inherited = await leadTarget(
      next.record.graph,
      s.root,
      { branch: "main", checkout: null },
      lead(s)
    );

    expect(inherited).toMatchObject({ code: "E-LEAD-CHECKOUT" });

    // The way on the refusal gives: back to the Lead's own checkout.
    const home = await retarget(s, next.record, { branch: null, checkout: s.root });

    expect(await accept(s, home.record)).toMatchObject({ ok: { merged: true } });
    expect(await rev(clone, "HEAD")).toBe(before);
  }),
  GIT_WORK_MS
);

test(
  "a retarget names the accepted Tasks the new branch lacks",
  withRepo(async (s) => {
    await gitText(s.root, ["branch", "behind", "main"]);
    await gitText(s.root, ["branch", "ahead", s.head]);

    const accepted = new Constellation({
      ...graphData(s.record.graph),
      attempts: [Attempt.make(Struct.assign(s.attempt, { state: "accepted" as const }))],
    });

    const request = (branch: string) => ({ branch, checkout: null });

    expect(await leadTarget(accepted, s.root, request("behind"), USER)).toMatchObject({
      unmerged: ["A"],
    });
    expect(await leadTarget(accepted, s.root, request("ahead"), USER)).toMatchObject({
      unmerged: [],
    });
  }),
  GIT_WORK_MS
);

test(
  "a retarget git can't hold is refused with the way on",
  withRepo(async (s) => {
    const missing = await refusedWith(s, { branch: "nope", checkout: null });

    expect(missing.code).toBe("E-RETARGET-BRANCH");
    expect(missing.fix).toContain("git branch nope");

    const stranger = await refusedWith(s, { branch: null, checkout: `${s.root}-other` });

    expect(stranger.code).toBe("E-RETARGET-CHECKOUT");
    // git prints C:/forward/slashes on Windows; the Daemon names native paths.
    expect(stranger.fix).toContain(
      resolve(await gitText(s.root, ["rev-parse", "--show-toplevel"]))
    );

    // Another Constellation's lead worktree, or a Task's, is never a target to name.
    const owned = join(`${s.root}.worktrees`, "c2", "@lead");
    await gitText(s.root, ["worktree", "add", "-q", "-b", "theirs", owned, "main"]);

    const managed = await refusedWith(s, { branch: null, checkout: owned }, USER);

    expect(managed.code).toBe("E-RETARGET-CHECKOUT");
    expect(managed.message).toContain("a worktree Polaris manages");
    expect((await refusedWith(s, { branch: "theirs", checkout: null })).fix).toContain(
      "choose another branch"
    );

    await gitText(s.root, ["checkout", "-q", "--detach"]);

    expect((await refusedWith(s, { branch: null, checkout: s.root })).code).toBe(
      "E-RETARGET-DETACHED"
    );
    expect((await refusedWith(s, { branch: null, checkout: null })).code).toBe("E-RETARGET");
  }),
  GIT_WORK_MS
);
