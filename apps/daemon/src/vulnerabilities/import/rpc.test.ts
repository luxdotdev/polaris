/** `vulnerabilities.import` over the RPC handlers and a real store (ENG-1087). */
import { expect, test } from "bun:test";
import { cpSync } from "node:fs";
import { join } from "node:path";
import {
  CommandId,
  DomainEvent,
  VulnerabilityBookKey,
  VulnerabilityCheckout,
  VulnerabilityRpcs,
  Worktree,
  WorktreeId,
} from "@polaris/protocol";
import { Effect, Layer, Result } from "effect";
import { RpcTest } from "effect/rpc";
import { tempDir } from "../../platform/tempDir.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { VulnerabilityRpcsLive } from "../rpc.ts";
import { HOME, layerAt, seed } from "../service.testing.ts";
import { FIXTURES } from "./import.testing.ts";

const served = () => Layer.provideMerge(VulnerabilityRpcsLive, layerAt(":memory:"));

test("the user imports a SARIF report and a Codex Security scan; importing again changes nothing", async () => {
  const dir = tempDir("polaris-import-rpc-");
  cpSync(join(FIXTURES, "semgrep.sarif"), join(dir, "semgrep.sarif"));
  cpSync(join(FIXTURES, "codex-scan"), join(dir, "scan"), { recursive: true });

  const seen = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed;
        const rpc = yield* RpcTest.makeClient(VulnerabilityRpcs);

        const importing = (id: string, path: string) =>
          rpc["vulnerabilities.import"]({
            commandId: CommandId.make(id),
            workspaceId: HOME,
            path: join(dir, path),
          });

        const semgrep = yield* importing("import-1", "semgrep.sarif");
        const scan = yield* importing("import-2", "scan");
        const again = yield* importing("import-3", "semgrep.sarif");
        const listed = yield* rpc["vulnerabilities.list"]({ workspaceId: HOME });
        const missing = yield* Effect.result(importing("import-4", "nothing.sarif"));

        return { semgrep, scan, again, listed, missing };
      })
    ).pipe(Effect.provide(served()))
  );

  expect(seen.semgrep).toMatchObject({
    alreadyImported: false,
    recorded: ["V-1", "V-2", "V-3"],
    foundAgain: [],
    dismissed: ["V-3"],
    skipped: 2,
    sweep: { id: "S-1", sessionId: null, harness: null, source: { tool: "Semgrep OSS" } },
  });
  expect(seen.scan).toMatchObject({ recorded: ["V-4", "V-5"], sweep: { id: "S-2" } });
  expect(seen.again).toMatchObject({ alreadyImported: true, recorded: [], sweep: { id: "S-1" } });
  expect(seen.listed.sweeps.map((sweep) => String(sweep.id))).toEqual(["S-1", "S-2"]);
  expect(seen.listed.vulnerabilities.find((v) => v.id === "V-3")?.dismissal).toMatchObject({
    reason: "false-positive",
    imported: { tool: "Semgrep OSS", justification: "False positive: the documented sample key" },
  });
  expect(Result.isFailure(seen.missing) ? seen.missing.failure : null).toMatchObject({
    code: "E-IMPORT",
  });
});

test("a user import writes the selected Worktree's book, not the Workspace root", async () => {
  const dir = tempDir("polaris-import-worktree-");
  const path = join(dir, "semgrep.sarif");
  const worktreeId = WorktreeId.make("wt-feature");
  cpSync(join(FIXTURES, "semgrep.sarif"), path);

  const { imported, worktree, root, books, all } = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed;
        const store = yield* EventStore;
        yield* store.commit({
          commandId: null,
          decide: () =>
            Effect.succeed([
              DomainEvent.cases.WorktreeDetected.make({
                worktree: new Worktree({
                  id: worktreeId,
                  workspaceId: HOME,
                  path: dir,
                  branch: "feature",
                  head: "",
                  createdBySessionId: null,
                  isMain: false,
                }),
              }),
            ]),
        });
        const rpc = yield* RpcTest.makeClient(VulnerabilityRpcs);

        const imported = yield* rpc["vulnerabilities.import"]({
          commandId: CommandId.make("import-feature"),
          workspaceId: HOME,
          worktreeId,
          path,
        });

        const worktree = yield* rpc["vulnerabilities.list"]({ workspaceId: HOME, worktreeId });
        const root = yield* rpc["vulnerabilities.list"]({ workspaceId: HOME });
        const books = yield* rpc["vulnerabilities.books"]({ workspaceId: HOME });

        const all = yield* rpc["vulnerabilities.list"]({
          workspaceId: HOME,
          checkout: VulnerabilityCheckout.cases.All.make({}),
        });

        return { imported, worktree, root, books, all };
      })
    ).pipe(Effect.provide(served()))
  );

  expect(imported.sweep.worktreeId).toBe(worktreeId);
  expect(worktree.sweeps.map(({ id }) => String(id))).toEqual(["S-1"]);
  expect(worktree.vulnerabilities.map(({ id }) => String(id))).toEqual(["V-1", "V-2", "V-3"]);
  expect(root).toMatchObject({ sweeps: [], vulnerabilities: [] });
  expect(books.books.map((b) => [b.handle, b.state, b.records])).toEqual([
    ["workspace", "live", 0],
    ["S-1", "live", 3],
  ]);
  expect(
    all.placements?.every(
      (p) => VulnerabilityBookKey.guards.Worktree(p.home) && p.home.worktreeId === worktreeId
    )
  ).toBe(true);
});
