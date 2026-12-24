/** V-106 (ENG-1643): a Loop worker whose Sweep the Loop would not count is refused, not guessed at. */
import { expect, test } from "bun:test";
import {
  Attempt,
  Constellation,
  DomainEvent,
  SessionId,
  TaskId,
  Workspace,
} from "@polaris/protocol";
import { Effect, Result, Schema } from "effect";
import { graphData } from "../constellation/data.ts";
import { A, dispatched, draft, WS } from "../engine/constellation.testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { commit, run } from "./runningRound.testing.ts";
import { AT, fixtureSession, start } from "./service.testing.ts";

const WORKER = SessionId.make("loop-worker");

const LOOP = { taskId: TaskId.make("L1"), round: 1 };

/** A worker's `sweep_start` with its session in `cwd` and its Attempt in /code.worktrees/w. */
const started = (cwd: string, dispatchedInLoop: typeof LOOP | null) =>
  run(
    Effect.gen(function* () {
      const { graph } = dispatched();

      yield* commit([
        DomainEvent.cases.WorkspaceRegistered.make({
          workspace: new Workspace({
            id: WS,
            path: "/code",
            name: "ws",
            isGitRepo: false,
            worktreeRoot: "/code.worktrees",
            hidden: false,
            registeredAt: AT,
          }),
        }),
        DomainEvent.cases.SessionCreated.make({
          session: fixtureSession(WORKER, WS, "codex", null, { cwd, worktreeId: null }),
        }),
        DomainEvent.cases.ConstellationStarted.make({
          constellationId: graph.id,
          revision: graph.revision,
          constellation: new Constellation(graphData(graph)),
        }),
        DomainEvent.cases.AttemptStarted.make({
          constellationId: graph.id,
          revision: graph.revision + 1,
          attempt: Schema.decodeSync(Attempt)({
            ...Schema.encodeSync(Attempt)(draft(A, "a-loop-worker", WORKER)),
            worktree: "/code.worktrees/w",
            dispatchedInLoop,
          }),
        }),
      ]);

      const result = yield* Effect.result(start(WORKER));
      const model = yield* EventStore.use((store) => store.model);
      const sweeps = [...(model.vulnerabilities?.get(WS)?.sweeps.values() ?? [])];

      return {
        refused: Result.isFailure(result) ? result.failure : null,
        origins: sweeps.map((sweep) => sweep.loopOrigin?.taskId ?? null),
      };
    })
  );

test("a Loop's worker outside its Attempt's checkout starts no Sweep", async () => {
  const { refused, origins } = await started("/code", LOOP);

  expect(refused).toMatchObject({ code: "E-CHECKOUT-UNSUPPORTED" });
  expect(origins).toEqual([]);
});

test("in its Attempt's checkout its Sweep carries the Loop, and outside a Loop nothing is refused", async () => {
  expect(await started("/code.worktrees/w", LOOP)).toEqual({
    refused: null,
    origins: [LOOP.taskId],
  });
  expect(await started("/code", null)).toEqual({ refused: null, origins: [null] });
});
