/**
 * Cross-book confinement and paired-Round visibility at the service layer (ADR 0146, V-70):
 * `heldVisibility` and Subagent inheritance of its parent pair's visibility and pairing.
 */
import { expect, test } from "bun:test";
import {
  AgentSession,
  Attempt,
  AttemptCause,
  AttemptId,
  CommandId,
  Constellation,
  ConstellationId,
  ConstellationSettings,
  DomainEvent,
  HostId,
  SessionId,
  Sweep,
  SweepId,
  SweepPairing,
  Task,
  TaskId,
  TaskSweep,
  TurnId,
  VulnerabilityCheckout,
  Worktree,
} from "@polaris/protocol";
import { Effect, Layer, Result, Schema } from "effect";
import { runningRounds } from "../constellation/sweeps/index.ts";
import { worktreeIdFor } from "../engine/decider.ts";
import { EventStore } from "../store/EventStore.ts";
import { listBooks, selectBooks } from "./books.ts";
import { VulnerabilityCommand } from "./commands.ts";
import { v } from "./decider.testing.ts";
import { pairBook } from "./pairBook.ts";
import { VulnerabilityRpcsLive } from "./rpc.ts";
import { heldVisibility } from "./seenBooks.ts";
import { Vulnerabilities } from "./service.ts";
import {
  AT,
  FINDER,
  finish,
  FIXER,
  fixtureSession,
  HOME,
  layerAt,
  record,
  seed,
  start,
} from "./service.testing.ts";

const served = () => Layer.provideMerge(VulnerabilityRpcsLive, layerAt(":memory:"));

const commit = (...events: ReadonlyArray<DomainEvent>) =>
  EventStore.use((store) =>
    store.commit({ commandId: null, decide: () => Effect.succeed(events) })
  );

const WT_PATH = "/code/ws-home.worktrees/paired-audit";

const WT_ID = worktreeIdFor(WT_PATH);

const taskOf = (id: string, title: string, parent: string | null, sweep: TaskSweep) =>
  new Task({
    id: TaskId.make(id),
    title,
    kind: "task",
    deps: [],
    area: ["src"],
    brief: title,
    criteria: [],
    parent: parent === null ? null : TaskId.make(parent),
    loop: null,
    sweep,
    revision: 1,
    canceled: false,
    round: null,
  });

const pairAttempt = (id: string, taskId: string, sessionId: SessionId) =>
  new Attempt({
    id: AttemptId.make(id),
    taskId: TaskId.make(taskId),
    revision: 1,
    cause: AttemptCause.cases.Initial.make({}),
    by: FINDER,
    sessionId,
    hostId: HostId.make("host-local"),
    worktree: WT_PATH,
    branch: "paired/audit",
    base: "main",
    round: null,
    dispatchedInLoop: null,
    state: "working",
    claimedAt: null,
    approvedByUserAt: null,
    handedUpAt: null,
    handedUpReason: null,
    nudgedAt: null,
    startedAt: AT,
  });

test("heldVisibility strips a running Round's Sweeps, contributions and book counts from cross-book views", async () => {
  const cId = ConstellationId.make("c-paired");

  const result = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed;
        yield* start(FINDER, "published");
        yield* record(FINDER, "Published flaw", "src/pub.ts");
        yield* finish(FINDER);

        const pairing = new SweepPairing({
          constellationId: cId,
          taskId: TaskId.make("R1"),
          worker: TaskId.make("R1-1"),
          round: 1,
          harness: "claude",
          model: "claude-mythos-5-2",
          pairs: 2,
          partitioned: false,
        });

        // A Sweep from a running Round records a new book and adds suggestedFix to V-1.
        yield* commit(
          DomainEvent.cases.SweepStarted.make({
            sweep: new Sweep({
              id: SweepId.make("S-2"),
              workspaceId: HOME,
              worktreeId: WT_ID,
              checkoutGeneration: 0,
              sessionId: FIXER,
              harness: "claude",
              model: "claude-mythos-5-2",
              source: null,
              scope: "running round",
              coverage: null,
              found: [],
              noLongerFound: [],
              fixed: [],
              startedAt: "2026-12-04T11:00:00.000Z",
              endedAt: null,
              pairing,
              loopOrigin: null,
            }),
          }),
          DomainEvent.cases.VulnerabilityUpdated.make({
            workspaceId: HOME,
            vulnerabilityId: v(1),
            sessionId: FIXER,
            pairing,
            evidence: null,
            suggestedFix: "SECRET RUNNING ROUND SUGGESTION",
            fix: null,
            links: [],
          })
        );

        const store = yield* EventStore;
        const model = yield* store.model;
        const all = model.vulnerabilities!.get(HOME)!;
        const held = (sweep: Sweep) => sweep.pairing?.taskId === TaskId.make("R1");

        const graph = new Constellation({
          id: cId,
          workspaceId: HOME,
          hostId: HostId.make("host-local"),
          leadSessionId: FINDER,
          name: "Paired",
          state: "running",
          revision: 1,
          settings: new ConstellationSettings({}),
          tasks: [
            taskOf(
              "R1",
              "Paired review",
              null,
              TaskSweep.cases.Paired.make({
                scope: "src",
                pairs: [
                  { harness: "claude", model: "claude-mythos-5-2" },
                  { harness: "codex", model: "gpt-daybreak-blue-latest" },
                ],
              })
            ),
            taskOf(
              "R1-1",
              "Pair 1",
              "R1",
              TaskSweep.cases.Pair.make({
                of: TaskId.make("R1"),
                scope: "src",
                harness: "claude",
                model: "claude-mythos-5-2",
                effort: null,
              })
            ),
          ],
          attempts: [],
          pendingNotifications: [],
          loops: [],
          createdAt: AT,
          updatedAt: AT,
        });

        yield* commit(
          DomainEvent.cases.ConstellationStarted.make({
            constellationId: cId,
            revision: 1,
            constellation: graph,
          })
        );

        const withRunning = yield* store.model;
        const running = runningRounds(withRunning.constellations);
        const vis = heldVisibility(withRunning, HOME, all, held, running.contribution);
        const projected = (yield* pairBook(store, vis, all, all.sweeps, HOME, model.sequence)).book;
        const books = yield* listBooks(withRunning, HOME, undefined, projected);

        const selected = yield* selectBooks(
          withRunning,
          HOME,
          VulnerabilityCheckout.cases.All.make({}),
          projected
        );

        return { projected, books, selected };
      })
    ).pipe(Effect.provide(served()))
  );

  expect([...result.projected.sweeps.keys()].map(String)).toEqual(["S-1"]);
  expect(result.projected.vulnerabilities.get(v(1))?.suggestedFix).toBeNull();
  // The held Worktree book does not leak into books listing.
  expect(result.books.books.map((b) => b.handle)).toEqual(["workspace"]);
  expect(result.selected.placements.map((p) => String(p.vulnerabilityId))).toEqual(["V-1"]);
});

test("a Subagent under a running pair inherits its parent's visibility, pairing and cross-book confinement", async () => {
  const PAIR_ONE = SessionId.make("pair-one-session");
  const PAIR_TWO = SessionId.make("pair-two-session");
  const SUB = SessionId.make("pair-one-subagent");
  const cId = ConstellationId.make("c-subagent");
  const wtPlacement = { cwd: WT_PATH, worktreeId: WT_ID };

  const subagentSession = (id: SessionId, parent: SessionId) => {
    const plain = Schema.encodeSync(AgentSession)(
      fixtureSession(id, HOME, "claude", null, wtPlacement)
    );

    return Schema.decodeSync(AgentSession)({
      ...plain,
      subagent: {
        parentSessionId: parent,
        parentTurnId: TurnId.make("turn-1"),
        name: "sub",
        background: false,
      },
    });
  };

  const result = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed;
        yield* start(FINDER, "root");
        yield* record(FINDER, "Root flaw", "src/root.ts");
        yield* finish(FINDER);

        yield* commit(
          DomainEvent.cases.WorktreeDetected.make({
            worktree: new Worktree({
              id: WT_ID,
              workspaceId: HOME,
              path: WT_PATH,
              branch: "paired/audit",
              head: "0123456789012345678901234567890123456789",
              createdBySessionId: PAIR_ONE,
              isMain: false,
            }),
          }),
          DomainEvent.cases.SessionCreated.make({
            session: fixtureSession(PAIR_ONE, HOME, "claude", "claude-mythos-5-2", wtPlacement),
          }),
          DomainEvent.cases.SessionCreated.make({
            session: fixtureSession(
              PAIR_TWO,
              HOME,
              "codex",
              "gpt-daybreak-blue-latest",
              wtPlacement
            ),
          }),
          DomainEvent.cases.SessionCreated.make({
            session: subagentSession(SUB, PAIR_ONE),
          }),
          DomainEvent.cases.ConstellationStarted.make({
            constellationId: cId,
            revision: 1,
            constellation: new Constellation({
              id: cId,
              workspaceId: HOME,
              hostId: HostId.make("host-local"),
              leadSessionId: FINDER,
              name: "Paired audit",
              state: "running",
              revision: 1,
              settings: new ConstellationSettings({}),
              tasks: [
                taskOf(
                  "R1",
                  "Paired review",
                  null,
                  TaskSweep.cases.Paired.make({
                    scope: "src",
                    pairs: [
                      { harness: "claude", model: "claude-mythos-5-2" },
                      { harness: "codex", model: "gpt-daybreak-blue-latest" },
                    ],
                  })
                ),
                taskOf(
                  "R1-1",
                  "Pair 1",
                  "R1",
                  TaskSweep.cases.Pair.make({
                    of: TaskId.make("R1"),
                    scope: "src",
                    harness: "claude",
                    model: "claude-mythos-5-2",
                    effort: null,
                  })
                ),
                taskOf(
                  "R1-2",
                  "Pair 2",
                  "R1",
                  TaskSweep.cases.Pair.make({
                    of: TaskId.make("R1"),
                    scope: "src",
                    harness: "codex",
                    model: "gpt-daybreak-blue-latest",
                    effort: null,
                  })
                ),
              ],
              attempts: [
                pairAttempt("att-1", "R1-1", PAIR_ONE),
                pairAttempt("att-2", "R1-2", PAIR_TWO),
              ],
              pendingNotifications: [],
              loops: [],
              createdAt: AT,
              updatedAt: AT,
            }),
          })
        );

        // Pair 2 sweeps and records V-2 in the shared Worktree.
        yield* start(PAIR_TWO, "pair two");
        yield* record(PAIR_TWO, "Pair two secret", "src/p2.ts");

        const service = yield* Vulnerabilities;
        const subSeesBefore = yield* service.seenBy(SUB, HOME);

        const subSeenIn = yield* Effect.result(
          service.seenIn(SUB, HOME, VulnerabilityCheckout.cases.All.make({}))
        );

        // Subagent writes in its own Worktree: inherits Pair 1's pairing so Pair 2 cannot see it.
        yield* start(SUB, "sub sweep");
        yield* record(SUB, "Subagent secret", "src/sub.ts");
        const pairTwoSees = yield* service.seenBy(PAIR_TWO, HOME);

        // Subagent cannot write across books via `home`.
        const subCaller = (yield* service.agent(SUB)).caller;

        const subCrossWrite = yield* Effect.result(
          service.command({
            workspaceId: HOME,
            caller: subCaller,
            home: v(1),
            commandId: CommandId.make("sub-cross-fix"),
            command: VulnerabilityCommand.Update({
              vulnerabilityId: v(1),
              evidence: null,
              suggestedFix: null,
              fix: { commit: null, note: "cross-book fix attempt" },
              proposeDismissal: null,
              links: [],
            }),
          })
        );

        // Open session outside the pair still sees only the published root book across books.
        const finderAll = yield* service.seenIn(
          FINDER,
          HOME,
          VulnerabilityCheckout.cases.All.make({})
        );

        return { subSeesBefore, subSeenIn, pairTwoSees, subCrossWrite, finderAll };
      })
    ).pipe(Effect.provide(served()))
  );

  expect(result.subSeesBefore.vulnerabilities.size).toBe(0);
  expect(result.subSeesBefore.sweeps.size).toBe(0);
  expect(Result.isFailure(result.subSeenIn) ? result.subSeenIn.failure : null).toMatchObject({
    code: "E-SWEEP-INDEPENDENT",
  });
  // Pair 2 sees only its own V-2, never Subagent's V-3.
  expect([...result.pairTwoSees.vulnerabilities.keys()].map(String)).toEqual(["V-2"]);
  expect(
    Result.isFailure(result.subCrossWrite) ? result.subCrossWrite.failure : null
  ).toMatchObject({ code: "E-UNKNOWN" });
  expect([...result.finderAll.book.vulnerabilities.keys()].map(String)).toEqual(["V-1"]);
  expect(result.finderAll.books.books.map((b) => b.handle)).toEqual(["workspace"]);
});
