/** A pair's Sweep left running (ENG-1104), through the real Constellations and Vulnerabilities. */
import { expect, test } from "bun:test";
import {
  AttemptId,
  Claim,
  CommandId,
  type ConstellationCommand,
  DomainEvent,
  PlanOperation,
  ReviewAction,
  type SessionId,
  SetConstellationStateAction,
  type SweepId,
  type TaskId,
  Workspace,
} from "@polaris/protocol";
import { Effect, Layer, Predicate, Result } from "effect";
import { AT, C, CID, HOST, LEAD, WS } from "../../engine/constellation.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { VulnerabilityCommand } from "../../vulnerabilities/commands.ts";
import { Vulnerabilities } from "../../vulnerabilities/service.ts";
import {
  as,
  finish,
  fixtureSession,
  record,
  start,
} from "../../vulnerabilities/service.testing.ts";
import { ConstellationOwner, ConstellationRuntime } from "../runtime.ts";
import { Constellations } from "../service.ts";
import { constellationAgreements } from "./status.ts";
import { ONE, SR1, SR2, sweepingEvents, TWO } from "./testing.ts";

const W1 = AttemptId.make("w1");

const W2 = AttemptId.make("w2");

const BRANCH = { [W1]: "polaris/SR-1", [W2]: "polaris/SR-2" };

const seed = [
  DomainEvent.cases.WorkspaceRegistered.make({
    workspace: new Workspace({
      id: WS,
      path: `/code/${WS}`,
      name: WS,
      isGitRepo: false,
      worktreeRoot: `/code/${WS}.worktrees`,
      hidden: false,
      registeredAt: AT,
    }),
  }),
  ...[LEAD, ONE, TWO].map((id) =>
    DomainEvent.cases.SessionCreated.make({ session: fixtureSession(id, WS, "claude", null) })
  ),
  ...sweepingEvents(),
];

const layer = Constellations.layer.pipe(
  Layer.provideMerge(Vulnerabilities.layer),
  Layer.provideMerge(EventStore.layerSqlite(":memory:")),
  Layer.provide(Layer.succeed(ConstellationOwner)(HOST)),
  Layer.provide(
    Layer.succeed(ConstellationRuntime)({
      prepare: (_binding, command: ConstellationCommand) =>
        Effect.succeed({
          attempts: [],
          newLeadSessionId: null,
          claimProbe: Predicate.isTagged(command, "WorkerClaim")
            ? { dirtyPaths: [], branch: command.claim.branch, head: command.claim.head }
            : null,
          recordedChecks: [],
        }),
      afterCommit: () => Effect.void,
      resumeWorking: () => Effect.void,
    })
  )
);

const run = <A, E>(
  body: Effect.Effect<A, E, Constellations | Vulnerabilities | EventStore>
): Promise<A> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* EventStore;
      yield* store.commit({ commandId: null, decide: () => Effect.succeed(seed) });

      return yield* body;
    }).pipe(Effect.provide(layer))
  );

let calls = 0;

/** Sends `command` as `sessionId`; the refusal's codes, none when it committed. */
const send = (sessionId: SessionId, command: ConstellationCommand) =>
  Effect.gen(function* () {
    const answered = yield* Effect.result(
      (yield* Constellations).command(
        { kind: "session", sessionId },
        CommandId.make(`unfinished-${++calls}`),
        command
      )
    );

    return Result.isFailure(answered) ? answered.failure.findings.map((f) => f.code) : [];
  });

const claim = (attemptId: typeof W1, sessionId: SessionId) =>
  send(
    sessionId,
    C.WorkerClaim.make({
      constellationId: CID,
      attemptId,
      claim: new Claim({
        branch: BRANCH[attemptId]!,
        head: "head",
        commits: [],
        receipts: [],
        notDone: [],
        followups: [],
        questions: [],
        outsideArea: [],
        decisions: [],
        summary: "Swept",
      }),
    })
  );

const now = Effect.gen(function* () {
  const model = yield* (yield* EventStore).model;
  const { graph } = model.constellations.get(CID)!;

  return {
    graph,
    sweeps: model.vulnerabilities!.get(WS)!.sweeps,
    agreement: constellationAgreements(model.vulnerabilities, graph)[0],
  };
});

const review = (attemptId: typeof W1, action: ReviewAction) =>
  Effect.flatMap(now, ({ graph }) =>
    send(
      LEAD,
      C.Review.make({
        constellationId: CID,
        attemptId,
        revision: graph.attempts.find((a) => a.id === attemptId)!.revision,
        action,
      })
    )
  );

const accept = ReviewAction.cases.Accept.make({ mergedHead: "head", receipts: [] });

const stop = ReviewAction.cases.Stop.make({ reason: "Host went away" });

const cancel = (taskId: TaskId) =>
  Effect.flatMap(now, ({ graph }) =>
    send(
      LEAD,
      C.Plan.make({
        constellationId: CID,
        operations: [
          PlanOperation.cases.Cancel.make({
            taskId,
            revision: graph.tasks.find((t) => t.id === taskId)!.revision,
          }),
        ],
      })
    )
  );

const ended = (sweeps: ReadonlyMap<SweepId, { readonly endedAt: string | null }>) =>
  [...sweeps.values()].map((sweep) => sweep.endedAt !== null);

test("a Claim before sweep_finish is refused; after it the Claims stand and the agreement is final", async () => {
  const seen = await run(
    Effect.gen(function* () {
      yield* start(ONE);
      yield* record(ONE, "SQL injection in the search route");
      yield* start(TWO);
      const early = yield* claim(W1, ONE);
      yield* finish(ONE);
      const claimed = yield* claim(W1, ONE);
      yield* finish(TWO);
      const second = yield* claim(W2, TWO);
      const accepted = [yield* review(W1, accept), yield* review(W2, accept)];

      return { early, claimed, second, accepted, ...(yield* now) };
    })
  );

  expect(seen.early).toEqual(["E-SWEEP-RUNNING"]);
  expect([seen.claimed, seen.second, ...seen.accepted]).toEqual([[], [], [], []]);
  expect(seen.agreement).toMatchObject({ settled: true, foundPending: 0, foundBySome: 1 });
});

test("a sibling's running Sweep doesn't refuse a Claim", async () => {
  const codes = await run(
    Effect.gen(function* () {
      yield* start(ONE);
      yield* start(TWO);
      yield* finish(ONE);

      return yield* claim(W1, ONE);
    })
  );

  expect(codes).toEqual([]);
});

test("canceling a pair's worker Task closes its Sweep with nothing checked, not its sibling's", async () => {
  const seen = await run(
    Effect.gen(function* () {
      yield* start(ONE);
      yield* start(TWO);
      yield* review(W2, stop);
      const codes = yield* cancel(SR2);

      return { codes, ...(yield* now) };
    })
  );

  expect(seen.codes).toEqual([]);
  expect(ended(seen.sweeps)).toEqual([false, true]);
  expect([...seen.sweeps.values()][1]?.coverage).toMatchObject({
    clean: [],
    notChecked: [expect.stringContaining("everything")],
  });
});

test("a lost pair's Sweep stays unfinished until its Task is canceled", async () => {
  const seen = await run(
    Effect.gen(function* () {
      yield* start(ONE);
      yield* start(TWO);
      yield* finish(TWO);
      yield* claim(W2, TWO);
      yield* review(W2, accept);
      const codes = yield* review(W1, stop);
      const lost = yield* now;
      const canceled = yield* cancel(SR1);

      return { codes, canceled, lost, after: yield* now };
    })
  );

  expect([seen.codes, seen.canceled]).toEqual([[], []]);
  // The Task can still be taken over, so what the pair missed is not known yet.
  expect(ended(seen.lost.sweeps)).toEqual([false, true]);
  expect(seen.lost.agreement?.settled).toBe(false);
  expect(ended(seen.after.sweeps)).toEqual([true, true]);
  expect(seen.after.agreement?.settled).toBe(true);
});

test("a Sweep started after the Claim closes when the last pair is accepted", async () => {
  const seen = await run(
    Effect.gen(function* () {
      for (const [attempt, session] of [
        [W1, ONE],
        [W2, TWO],
      ] as const) {
        yield* start(session);
        yield* finish(session);
        yield* claim(attempt, session);
      }

      yield* as(ONE, VulnerabilityCommand.StartSweep({ scope: "again" }));
      yield* review(W1, accept);
      const between = yield* now;
      yield* review(W2, accept);

      return { between, after: yield* now };
    })
  );

  expect(ended(seen.between.sweeps)).toEqual([true, true, false]);
  expect(ended(seen.after.sweeps)).toEqual([true, true, true]);
  expect(seen.after.agreement?.settled).toBe(true);
});

test("completing the Constellation closes a lost pair's Sweep", async () => {
  const seen = await run(
    Effect.gen(function* () {
      yield* start(ONE);
      yield* review(W1, stop);
      yield* review(W2, stop);

      const codes = yield* send(
        LEAD,
        C.SetState.make({
          constellationId: CID,
          action: SetConstellationStateAction.cases.Complete.make({}),
        })
      );

      return { codes, ...(yield* now) };
    })
  );

  expect(seen.codes).toEqual([]);
  expect(ended(seen.sweeps)).toEqual([true]);
});
