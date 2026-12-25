import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  Attempt,
  AttemptCause,
  CommandId,
  type ConstellationCommand,
  DomainEvent,
  PlanOperation,
  ReviewAction,
  WorkerPlacement,
  Workspace,
  WorktreeRequest,
  CheckReceipt,
  ToolCallReference,
  TurnId,
} from "@polaris/protocol";
import { Context, Effect, Layer, Predicate, Struct } from "effect";
import { gitText } from "../../git/git.ts";
import { mergedInto } from "../../git/constellationBundles.ts";
import { commitAll, makeRepo, removeTempDir, write } from "../../git/testing.ts";
import { newTempDir } from "../../platform/tempDir.testing.ts";
import { McpTokens } from "../../mcp/tokens.ts";
import { EventStore } from "../../store/EventStore.ts";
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
  report,
  task,
} from "../../engine/constellation.testing.ts";
import type { ConstellationContext } from "../../engine/constellation.inputs.ts";
import { ConstellationDefaultsPath } from "../defaults.ts";
import {
  ConstellationOwner,
  ConstellationRuntime,
  type ConstellationRuntimeService,
} from "../runtime.ts";
import { Constellations } from "../service.ts";
import { ConstellationWorktrees } from "../worktrees.ts";
import { fixtureSession } from "./fakeHost.testing.ts";
import { withWorktreePreparation } from "./preparation.ts";
import { TransferStorage } from "./storage.ts";

const id = (name: string) => CommandId.make(name);

/** Commits a command as the decider would, without the runtime: the scene before the Accept. */
const decided = (commandId: string, command: ConstellationCommand, context: ConstellationContext) =>
  Effect.gen(function* () {
    const store = yield* EventStore;

    yield* store.commit({
      commandId: id(commandId),
      decide: (model) => {
        const decision = decideConstellation(model.constellations.get(CID), command, context);

        return decision.rejection === null
          ? Effect.succeed(decision.events)
          : Effect.fail(decision.rejection);
      },
    });
  });

const fallback = Context.get(Context.empty(), ConstellationRuntime);

/** The fallback runtime, but a SendBack allocates `next` as the new Attempt. */
const sendingBack = (next: Attempt): ConstellationRuntimeService => ({
  ...fallback,
  prepare: (binding, command, model, commandId) =>
    Effect.map(fallback.prepare(binding, command, model, commandId), (prepared) =>
      Predicate.isTagged(command, "Review") && Predicate.isTagged(command.action, "SendBack")
        ? { ...prepared, attempts: [next] }
        : prepared
    ),
});

const layers = (root: string, runtimeBase: ConstellationRuntimeService = fallback) => {
  const base = Layer.mergeAll(
    EventStore.layerSqlite(join(root, "store.sqlite")),
    McpTokens.layer(join(root, "tokens.sqlite")),
    ConstellationWorktrees.layer.pipe(Layer.provideMerge(TransferStorage.layer(":memory:")))
  ).pipe(Layer.provideMerge(Layer.succeed(ConstellationOwner)(HOST)));

  const runtime = Layer.effect(ConstellationRuntime, withWorktreePreparation(runtimeBase));

  return Constellations.layer.pipe(
    Layer.provideMerge(runtime.pipe(Layer.provideMerge(base))),
    Layer.provide(Layer.succeed(ConstellationDefaultsPath)(join(root, "defaults.json")))
  );
};

/** A started Constellation whose one Task runs as `attempt` in `repo`. */
const started = (repo: string, attempt: Attempt, integrate = false) =>
  Effect.gen(function* () {
    const store = yield* EventStore;
    yield* store.commit({
      commandId: id("seed"),
      decide: () =>
        Effect.succeed([
          DomainEvent.cases.WorkspaceRegistered.make({
            workspace: Workspace.make({
              id: WS,
              path: repo,
              name: "accept",
              isGitRepo: true,
              worktreeRoot: `${repo}.worktrees`,
              hidden: false,
              registeredAt: AT,
            }),
          }),
          DomainEvent.cases.SessionCreated.make({ session: fixtureSession(repo) }),
        ]),
    });

    const plan = C.Plan.make({
      constellationId: CID,
      start: { name: "accept", workspaceId: WS, leadSessionId: LEAD },
      operations: [PlanOperation.cases.Add.make({ task: task() })],
    });

    if (integrate) yield* (yield* Constellations).command({ kind: "user" }, id("plan"), plan);
    else yield* decided("plan", plan, ctx());
    yield* decided(
      "dispatch",
      C.Dispatch.make({
        constellationId: CID,
        tasks: [
          {
            taskId: attempt.taskId,
            worker: WorkerPlacement.cases.Existing.make({ sessionId: attempt.sessionId }),
          },
        ],
      }),
      ctx({ attempts: [attempt] })
    );
  });

test("a new plan merges Accepts in its integration worktree without touching the Lead's checkout", async () => {
  const root = newTempDir("integration-", { short: true });
  const repo = await makeRepo({ "README.md": "base\n" });
  const tree = `${repo}.worktrees/A`;
  const integration = join(`${repo}.worktrees`, CID, "integration");

  try {
    await gitText(repo, ["worktree", "add", "-q", "-b", "polaris/A", tree]);
    const attempt = Attempt.make(Struct.assign(draft(), { worktree: tree, branch: "polaris/A" }));
    const base = await gitText(repo, ["rev-parse", "HEAD"]);
    write(repo, "README.md", "the user's uncommitted edit\n");
    write(tree, "README.md", "the worker's committed edit\n");
    const head = await commitAll(tree, "worker");

    await Effect.runPromise(
      Effect.gen(function* () {
        const graphs = yield* Constellations;
        yield* started(repo, attempt, true);
        expect(yield* Effect.promise(() => gitText(integration, ["rev-parse", "HEAD"]))).toBe(base);
        const trees = yield* ConstellationWorktrees;

        const placement = yield* Effect.flip(
          trees.prepare(
            WorktreeRequest.make({
              key: "integration-as-worker",
              constellationId: CID,
              task: task(),
              repoPath: repo,
              leadPath: repo,
              branchPrefix: "polaris",
              base: null,
              worktree: integration,
              branch: null,
            })
          )
        );

        expect(placement.message).toBe("That worktree is reserved for Constellation integration");
        yield* decided(
          "claim",
          C.WorkerClaim.make({
            constellationId: CID,
            attemptId: attempt.id,
            claim: report(attempt.branch, head),
          }),
          ctx({
            binding: { kind: "session", sessionId: attempt.sessionId },
            claimProbe: { dirtyPaths: [], branch: attempt.branch, head },
          })
        );
        const { constellation } = yield* graphs.status({ kind: "user" }, CID, true);

        const result = yield* graphs.command(
          { kind: "user" },
          id("accept"),
          C.Review.make({
            constellationId: CID,
            attemptId: attempt.id,
            revision: constellation!.attempts[0]!.revision,
            action: ReviewAction.cases.Accept.make({ mergedHead: head, receipts: [] }),
          })
        );

        expect(result.constellation?.attempts[0]?.mergedHead).toBe(head);
        expect(yield* Effect.promise(() => gitText(integration, ["rev-parse", "HEAD"]))).toBe(head);
      }).pipe(Effect.provide(layers(root)))
    );
    expect(await gitText(repo, ["branch", "--show-current"])).toBe("main");
    expect(await gitText(repo, ["rev-parse", "HEAD"])).toBe(base);
    expect(readFileSync(join(repo, "README.md"), "utf8")).toBe("the user's uncommitted edit\n");
  } finally {
    removeTempDir(root);
    removeTempDir(`${repo}.worktrees`);
    removeTempDir(repo);
  }
}, 60_000);

test("the user's Accept merges the claimed head it saw into the Lead's branch, never an older one", async () => {
  const root = newTempDir("c1am-", { short: true });
  const repo = await makeRepo();
  const tree = `${repo}.worktrees/A`;

  try {
    await gitText(repo, ["worktree", "add", "-q", "-b", "polaris/A", tree]);
    const attempt = Attempt.make(Struct.assign(draft(), { worktree: tree, branch: "polaris/A" }));
    const worker = { kind: "session" as const, sessionId: attempt.sessionId };

    const claim = (name: string, head: string) =>
      decided(
        name,
        C.WorkerClaim.make({
          constellationId: CID,
          attemptId: attempt.id,
          claim: report(attempt.branch, head),
        }),
        ctx({ binding: worker, claimProbe: { dirtyPaths: [], branch: attempt.branch, head } })
      );

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const graphs = yield* Constellations;
          yield* started(repo, attempt);

          write(tree, "work.txt", "first\n");
          const first = yield* Effect.promise(() => commitAll(tree, "first"));
          yield* claim("claim-1", first);

          const seenFirst = (yield* graphs.status({ kind: "user" }, CID, true)).constellation!
            .attempts[0]!.revision;

          write(repo, "lead.txt", "the lead moved on\n");
          const leadBefore = yield* Effect.promise(() => commitAll(repo, "lead"));
          write(tree, "work.txt", "amended\n");
          const amended = yield* Effect.promise(() => commitAll(tree, "amended"));
          yield* claim("claim-2", amended);

          const seenAmended = (yield* graphs.status({ kind: "user" }, CID, true)).constellation!
            .attempts[0]!.revision;

          yield* decided(
            "progress",
            C.WorkerProgress.make({ constellationId: CID, attemptId: attempt.id, note: "idle" }),
            ctx({ binding: worker })
          );

          const accept = (name: string, revision: number, head: string) =>
            graphs
              .command(
                { kind: "user" },
                id(name),
                C.Review.make({
                  constellationId: CID,
                  attemptId: attempt.id,
                  revision,
                  action: ReviewAction.cases.Accept.make({ mergedHead: head, receipts: [] }),
                })
              )
              .pipe(
                Effect.as("accepted"),
                Effect.catchTag("ConstellationRejected", (e) =>
                  Effect.succeed(e.findings.map((f) => f.code).join(","))
                )
              );

          expect(yield* accept("stale", seenFirst, first)).toContain("E-REVISION");
          expect(yield* Effect.promise(() => gitText(repo, ["rev-parse", "HEAD"]))).toBe(
            leadBefore
          );
          expect(yield* Effect.promise(() => mergedInto(repo, first, "HEAD"))).toBe(false);

          expect(yield* accept("current", seenAmended, amended)).toBe("accepted");

          const accepted = (yield* graphs.status({ kind: "user" }, CID, true)).constellation!
            .attempts[0]!;

          expect(accepted.state).toBe("accepted");
          expect(accepted.mergedHead).toBe(amended);
          expect(
            yield* Effect.promise(() => gitText(repo, ["rev-parse", "HEAD^1", "HEAD^2"]))
          ).toBe(`${leadBefore}\n${amended}`);
        })
      ).pipe(Effect.provide(layers(root)))
    );
  } finally {
    removeTempDir(root);
    removeTempDir(`${repo}.worktrees`);
    removeTempDir(repo);
  }
}, 60_000);

test("an Accept whose merge conflicts sends the Claim back to its worker with E-MERGE-CONFLICT", async () => {
  const root = newTempDir("c1mc-", { short: true });
  const repo = await makeRepo();
  const tree = `${repo}.worktrees/A`;

  try {
    await gitText(repo, ["worktree", "add", "-q", "-b", "polaris/A", tree]);
    const attempt = Attempt.make(Struct.assign(draft(), { worktree: tree, branch: "polaris/A" }));
    const next = Attempt.make(Struct.assign(draft(attempt.taskId, "a2", attempt.sessionId), {}));
    const base = Effect.promise(() => gitText(repo, ["branch", "--show-current"]));

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const graphs = yield* Constellations;
          yield* started(repo, attempt);

          write(tree, "shared.txt", "the worker's line\n");
          const head = yield* Effect.promise(() => commitAll(tree, "worker"));
          yield* decided(
            "claim",
            C.WorkerClaim.make({
              constellationId: CID,
              attemptId: attempt.id,
              claim: report(attempt.branch, head),
            }),
            ctx({
              binding: { kind: "session", sessionId: attempt.sessionId },
              claimProbe: { dirtyPaths: [], branch: attempt.branch, head },
            })
          );
          write(repo, "shared.txt", "the lead's line\n");
          const leadBefore = yield* Effect.promise(() => commitAll(repo, "lead"));

          const seen = (yield* graphs.status({ kind: "user" }, CID, true)).constellation!
            .attempts[0]!.revision;

          const result = yield* graphs.command(
            { kind: "user" },
            id("accept"),
            C.Review.make({
              constellationId: CID,
              attemptId: attempt.id,
              revision: seen,
              action: ReviewAction.cases.Accept.make({ mergedHead: head, receipts: [] }),
            })
          );

          expect(result.next).toContain(
            `Polaris sent ${attempt.taskId} back to its worker to merge ${yield* base} first`
          );
          expect(yield* Effect.promise(() => gitText(repo, ["rev-parse", "HEAD"]))).toBe(
            leadBefore
          );

          const [rejected, retry] = (yield* graphs.status({ kind: "user" }, CID, true))
            .constellation!.attempts;

          expect(rejected?.state).toBe("rejected");
          expect(rejected?.rejectionReason).toStartWith("E-MERGE-CONFLICT: ");
          expect(rejected?.rejectionReason).toContain("shared.txt");
          expect(retry?.sessionId).toBe(attempt.sessionId);
          expect(retry?.cause).toEqual(
            AttemptCause.cases.MergeConflict.make({ ref: attempt.id, base: yield* base })
          );
        })
      ).pipe(Effect.provide(layers(root, sendingBack(next))))
    );
  } finally {
    removeTempDir(root);
    removeTempDir(`${repo}.worktrees`);
    removeTempDir(repo);
  }
}, 60_000);

test("an Accept citing a worker's command from outside its Attempt merges nothing (V-103)", async () => {
  const root = newTempDir("cite-", { short: true });
  const repo = await makeRepo();
  const tree = `${repo}.worktrees/A`;

  try {
    await gitText(repo, ["worktree", "add", "-q", "-b", "polaris/A", tree]);
    await gitText(tree, ["commit", "-q", "--allow-empty", "--no-gpg-sign", "-m", "work"]);
    const head = await gitText(tree, ["rev-parse", "HEAD"]);
    const base = await gitText(repo, ["rev-parse", "HEAD"]);
    const attempt = Attempt.make(Struct.assign(draft(), { worktree: tree, branch: "polaris/A" }));

    const refused = await Effect.runPromise(
      Effect.gen(function* () {
        yield* started(repo, attempt);
        yield* decided(
          "claim",
          C.WorkerClaim.make({
            constellationId: CID,
            attemptId: attempt.id,
            claim: report(attempt.branch, head),
          }),
          ctx({
            binding: { kind: "session", sessionId: attempt.sessionId },
            claimProbe: { dirtyPaths: [], branch: attempt.branch, head },
          })
        );
        const graphs = yield* Constellations;
        const { constellation } = yield* graphs.status({ kind: "user" }, CID, true);

        return yield* Effect.flip(
          graphs.command(
            { kind: "user" },
            id("accept"),
            C.Review.make({
              constellationId: CID,
              attemptId: attempt.id,
              revision: constellation!.attempts[0]!.revision,
              action: ReviewAction.cases.Accept.make({
                mergedHead: head,
                receipts: [
                  CheckReceipt.cases.Verified.make({
                    label: "tests",
                    item: new ToolCallReference({
                      hostId: HOST,
                      sessionId: attempt.sessionId,
                      turnId: TurnId.make("earlier"),
                      itemId: "stale",
                    }),
                  }),
                ],
              }),
            })
          )
        );
      }).pipe(Effect.provide(layers(root)))
    );

    expect(refused.findings.map((f) => f.code)).toEqual(["E-RECEIPT-UNKNOWN"]);
    expect(await gitText(repo, ["rev-parse", "HEAD"])).toBe(base);
  } finally {
    removeTempDir(root);
    removeTempDir(`${repo}.worktrees`);
    removeTempDir(repo);
  }
}, 60_000);
