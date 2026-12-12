/** A Loop of paired Sweeps with its Lead in the Workspace directory, for running-Round tests. */
import {
  DomainEvent,
  type SessionId,
  type VulnerabilityId,
  Workspace,
  Worktree,
} from "@polaris/protocol";
import { Effect, Result, Schema } from "effect";
import { pairedSweeps } from "../constellation/sweeps/index.ts";
import { loopedReview } from "../constellation/sweeps/loop.testing.ts";
import { ONE, TWO, SR1 } from "../constellation/sweeps/testing.ts";
import { AT as LOOP_AT, draft, LEAD, WS } from "../engine/constellation.testing.ts";
import { worktreeIdFor } from "../engine/decider.ts";
import { EventStore } from "../store/EventStore.ts";
import { AT, fixtureSession, layerAt } from "./service.testing.ts";
import type { Vulnerabilities } from "./service.ts";

const ROOT = "/code";

export const commit = (events: ReadonlyArray<DomainEvent>) =>
  EventStore.use((store) =>
    store.commit({ commandId: null, decide: () => Effect.succeed(events) })
  );

/**
 * A running pair's merge as an older Daemon committed it, stamped with the pair's pairing;
 * this Daemon refuses a running pair's merge (V-407), so only a log holds one.
 */
export const legacyPairMerge = (session: SessionId, from: VulnerabilityId, into: VulnerabilityId) =>
  Effect.gen(function* () {
    const { pairing } = pairedSweeps(yield* EventStore.use((store) => store.model), session);

    if (pairing === null) return yield* Effect.die(`${session} is not a running pair`);

    yield* commit([
      DomainEvent.cases.VulnerabilitiesMerged.make({
        workspaceId: WS,
        from,
        into,
        reopens: false,
        sessionId: session,
        pairing,
      }),
    ]);
  });

/** A pair's session in its Round-1 Worktree, or in the Workspace directory when `at` is null. */
export const pairSession = (id: SessionId, worktree: string | null) => {
  const cwd = worktree ?? ROOT;

  return [
    ...(worktree === null
      ? []
      : [
          DomainEvent.cases.WorktreeDetected.make({
            worktree: new Worktree({
              id: worktreeIdFor(worktree),
              workspaceId: WS,
              path: worktree,
              branch: `branch-${id}`,
              head: "base",
              createdBySessionId: id,
              isMain: false,
            }),
          }),
        ]),
    DomainEvent.cases.SessionCreated.make({
      session: fixtureSession(id, WS, "claude", "claude-mythos-5-2", { cwd, worktreeId: null }),
    }),
  ];
};

/** After every write a test commits: the Loop's later Rounds start after the earlier Round's writes. */
const LATER = "2099-01-01T00:00:00.000Z";

const afterWrites = (event: DomainEvent) =>
  Schema.decodeUnknownSync(DomainEvent)(
    JSON.parse(JSON.stringify(Schema.encodeSync(DomainEvent)(event)).replaceAll(LOOP_AT, LATER))
  );

/** The Workspace, the Lead in its directory, and the pairs; the Loop's events up to Round `through`. */
export const seeded = (through: number, inRoot: boolean) => {
  const { events, firstDispatch } = loopedReview(through);

  return {
    setup: commit([
      DomainEvent.cases.WorkspaceRegistered.make({
        workspace: new Workspace({
          id: WS,
          path: ROOT,
          name: "Repo",
          isGitRepo: false,
          worktreeRoot: "/tmp",
          hidden: false,
          registeredAt: AT,
        }),
      }),
      DomainEvent.cases.SessionCreated.make({
        session: fixtureSession(LEAD, WS, "codex", null, { cwd: ROOT, worktreeId: null }),
      }),
      ...pairSession(ONE, inRoot ? null : draft(SR1, "w1", ONE).worktree),
      ...pairSession(TWO, inRoot ? null : "/tmp/w2"),
      ...events.slice(0, firstDispatch),
    ]),
    rest: commit(events.slice(firstDispatch).map(afterWrites)),
  };
};

export const refusal = <A, E>(result: Result.Result<A, E>) =>
  Result.isFailure(result) ? result.failure : null;

export const run = <A, E>(program: Effect.Effect<A, E, EventStore | Vulnerabilities>) =>
  Effect.runPromise(program.pipe(Effect.provide(layerAt(":memory:"))));
