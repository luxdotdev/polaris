import { expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { CommandId, DomainEvent, PlanOperation, Workspace } from "@polaris/protocol";
import { Context, Effect, Layer } from "effect";
import { gitText } from "../../git/git.ts";
import { makeRepo, removeTempDir } from "../../git/testing.ts";
import { newTempDir } from "../../platform/tempDir.testing.ts";
import { McpTokens } from "../../mcp/tokens.ts";
import { EventStore } from "../../store/EventStore.ts";
import { AT, C, CID, HOST, LEAD, WS, task } from "../../engine/constellation.testing.ts";
import type { ConstellationBinding } from "../../engine/constellation.inputs.ts";
import { ConstellationDefaultsPath } from "../defaults.ts";
import { ConstellationOwner, ConstellationRuntime } from "../runtime.ts";
import { Constellations } from "../service.ts";
import { ConstellationWorktrees } from "../worktrees.ts";
import { fixtureSession } from "./fakeHost.testing.ts";
import { withWorktreePreparation } from "./preparation.ts";
import { TransferStorage } from "./storage.ts";

const layers = (root: string) => {
  const base = Layer.mergeAll(
    EventStore.layerSqlite(join(root, "store.sqlite")),
    McpTokens.layer(join(root, "tokens.sqlite")),
    ConstellationWorktrees.layer.pipe(Layer.provideMerge(TransferStorage.layer(":memory:")))
  ).pipe(Layer.provideMerge(Layer.succeed(ConstellationOwner)(HOST)));

  const runtime = Layer.effect(
    ConstellationRuntime,
    withWorktreePreparation(Context.get(Context.empty(), ConstellationRuntime))
  );

  return Constellations.layer.pipe(
    Layer.provideMerge(runtime.pipe(Layer.provideMerge(base))),
    Layer.provide(Layer.succeed(ConstellationDefaultsPath)(join(root, "defaults.json")))
  );
};

const LEAD_BINDING: ConstellationBinding = { kind: "session", sessionId: LEAD };

test("the Lead's binding is refused a checkout it didn't start in; the user's binding retargets to it", async () => {
  const root = newTempDir("c1rt-", { short: true });
  const repo = await makeRepo();
  const other = `${repo}-other`;

  try {
    await gitText(repo, ["worktree", "add", "-q", "-b", "integration", other]);
    await gitText(repo, ["branch", "landing"]);
    // git prints C:/forward/slashes on Windows; the Daemon records native paths.
    const foreign = resolve(await gitText(other, ["rev-parse", "--show-toplevel"]));

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const store = yield* EventStore;
          const graphs = yield* Constellations;

          yield* store.commit({
            commandId: CommandId.make("seed"),
            decide: () =>
              Effect.succeed([
                DomainEvent.cases.WorkspaceRegistered.make({
                  workspace: Workspace.make({
                    id: WS,
                    path: repo,
                    name: "retarget",
                    isGitRepo: true,
                    worktreeRoot: `${repo}.worktrees`,
                    hidden: false,
                    registeredAt: AT,
                  }),
                }),
                DomainEvent.cases.SessionCreated.make({ session: fixtureSession(repo) }),
              ]),
          });
          yield* graphs.command(
            LEAD_BINDING,
            CommandId.make("plan"),
            C.Plan.make({
              constellationId: CID,
              start: { name: "retarget", workspaceId: WS, leadSessionId: LEAD },
              operations: [PlanOperation.cases.Add.make({ task: task() })],
            })
          );

          const retarget = (
            name: string,
            binding: ConstellationBinding,
            target: { readonly branch?: string; readonly checkout?: string }
          ) =>
            graphs
              .command(
                binding,
                CommandId.make(name),
                C.Retarget.make({ constellationId: CID, ...target })
              )
              .pipe(
                Effect.as("retargeted"),
                Effect.catchTag("ConstellationRejected", (e) =>
                  Effect.succeed(e.findings.map((f) => `${f.code}: ${f.fix}`).join("\n"))
                )
              );

          const graph = Effect.map(
            graphs.status({ kind: "user" }, CID, true),
            (status) => status.constellation
          );

          const refused = yield* retarget("lead-foreign", LEAD_BINDING, { checkout: other });

          expect(refused).toStartWith("E-RETARGET-CHECKOUT: Retarget the branch instead");
          expect(refused).toContain("ask the user");
          const startingBranch = `polaris/integration/${CID}/lead`;
          expect(yield* graph).toMatchObject({ leadBranch: startingBranch });
          expect((yield* graph)?.leadCheckout).toBeUndefined();

          expect(yield* retarget("lead-branch", LEAD_BINDING, { branch: "landing" })).toBe(
            "retargeted"
          );
          expect(yield* graph).toMatchObject({ leadBranch: "landing" });
          expect(
            yield* retarget("lead-integration", LEAD_BINDING, { branch: startingBranch })
          ).toBe("retargeted");
          expect(yield* graph).toMatchObject({ leadBranch: startingBranch });

          expect(yield* retarget("user-foreign", { kind: "user" }, { checkout: other })).toBe(
            "retargeted"
          );
          expect(yield* graph).toMatchObject({ leadBranch: "integration", leadCheckout: foreign });

          // Its own checkout stays the one its session started in, after the user moved the target.
          expect(yield* retarget("lead-again", LEAD_BINDING, { checkout: other })).toStartWith(
            "E-RETARGET-CHECKOUT"
          );
          expect(yield* retarget("lead-home", LEAD_BINDING, { checkout: repo })).toBe("retargeted");
          expect(yield* graph).toMatchObject({ leadBranch: "main" });
        })
      ).pipe(Effect.provide(layers(root)))
    );
  } finally {
    removeTempDir(root);
    removeTempDir(other);
    removeTempDir(`${repo}.worktrees`);
    removeTempDir(repo);
  }
}, 30_000);
