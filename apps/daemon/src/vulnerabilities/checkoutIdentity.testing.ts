/** A real Git Worktree in the store, with one session working in its subdirectory. */
import { dirname, join } from "node:path";
import {
  DomainEvent,
  type VulnerabilityDraft,
  VulnerabilityEvidence,
  VulnerabilityLocation,
  Workspace,
  Worktree,
} from "@polaris/protocol";
import { Effect } from "effect";
import { worktreeIdFor } from "../engine/decider.ts";
import { EventStore } from "../store/EventStore.ts";
import { VulnerabilityCommand } from "./commands.ts";
import { fingerprintsOf } from "./fingerprint.ts";
import { as, AT, FINDER, finish, fixtureSession, HOME, start } from "./service.testing.ts";

export const seedCheckout = (root: string, cwd: string, head: string) =>
  EventStore.use((store) =>
    store.commit({
      commandId: null,
      decide: () => {
        const worktreeId = worktreeIdFor(cwd);

        return Effect.succeed([
          DomainEvent.cases.WorkspaceRegistered.make({
            workspace: new Workspace({
              id: HOME,
              path: root,
              name: "Repo",
              isGitRepo: true,
              worktreeRoot: dirname(cwd),
              hidden: false,
              registeredAt: AT,
            }),
          }),
          DomainEvent.cases.WorktreeDetected.make({
            worktree: new Worktree({
              id: worktreeId,
              workspaceId: HOME,
              path: cwd,
              branch: "feature",
              head,
              createdBySessionId: null,
              isMain: false,
            }),
          }),
          DomainEvent.cases.SessionCreated.make({
            session: fixtureSession(FINDER, HOME, "claude", null, {
              cwd: join(cwd, "src"),
              worktreeId: null,
            }),
          }),
        ]);
      },
    })
  );

const draft: VulnerabilityDraft = {
  title: "Incorrect heading in generated sample",
  severity: "high",
  locations: [
    VulnerabilityLocation.cases.Code.make({ path: "src/example.txt", lines: { start: 1, end: 1 } }),
  ],
  description: "The sample caption does not match its heading.",
  attackScenario: "This fixture only contains sample text.",
  suggestedFix: null,
  evidence: VulnerabilityEvidence.cases.Reasoned.make({}),
  cwe: null,
};

export const recordSample = () =>
  as(
    FINDER,
    VulnerabilityCommand.Record({ draft, fingerprints: fingerprintsOf(draft, null), known: null })
  );

export const sweep = Effect.gen(function* () {
  yield* start(FINDER);
  yield* recordSample();

  return yield* finish(FINDER);
});
