import { expect } from "bun:test";
import { symlink } from "node:fs/promises";
import { join } from "node:path";
import * as P from "@polaris/protocol";
import { Effect } from "effect";
import { posixTest } from "../../platform/testing.ts";
import { scopedTempDir } from "../../platform/tempDir.testing.ts";
import { fixture, hostId, run } from "./core.testing.ts";
import { LanguageTrustGrantAuthority } from "./ports.ts";

const grant = Effect.provideService(LanguageTrustGrantAuthority, { authorize: () => Effect.void });

const symlinkTest = posixTest("symlinks need privileges on Windows");

symlinkTest(
  "Trust set by scope works for a Workspace registered through a symlink (ENG-1130)",
  async () => {
    await run(
      Effect.gen(function* () {
        const f = yield* fixture();
        const links = yield* scopedTempDir("m31-trust-link-", { short: true });
        const linked = join(links, "linked");
        yield* Effect.promise(() => symlink(f.root, linked));

        const workspaceId = P.WorkspaceId.make("linked-workspace");

        yield* f.store.commit({
          commandId: null,
          decide: () =>
            Effect.succeed([
              P.DomainEvent.cases.WorkspaceRegistered.make({
                workspace: new P.Workspace({
                  id: workspaceId,
                  path: linked,
                  name: "linked",
                  isGitRepo: false,
                  worktreeRoot: join(links, "trees"),
                  hidden: false,
                  registeredAt: new Date().toISOString(),
                }),
              }),
            ]),
        });

        const scope = P.LanguageTrustScope.cases.Workspace.make({ hostId, workspaceId });
        const trusted = yield* f.run(f.core.trustSet(scope, true, 0).pipe(grant));

        expect(trusted.decision).toBe("trusted");
        expect((yield* f.run(f.core.trustGet(scope))).trusted).toBe(true);
      })
    );
  }
);
