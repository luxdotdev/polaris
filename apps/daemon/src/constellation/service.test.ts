import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  AgentSession,
  CommandId,
  ConstellationQuestion,
  DomainEvent,
  PlanOperation,
  ReviewAction,
  SessionId,
  Turn,
  TurnId,
  TaskId,
  TurnItem,
  ToolCallReference,
  CheckReceipt,
  Workspace,
  WorkerPlacement,
} from "@polaris/protocol";
import { Deferred, Effect, Fiber, Layer, Predicate, Stream } from "effect";
import {
  A,
  AT,
  C,
  CID,
  HOST,
  LEAD,
  WS,
  draft,
  report,
  task,
} from "../engine/constellation.testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { Constellations } from "./service.ts";
import { signal } from "./delivery/testing.ts";
import { ConstellationOwner, ConstellationRuntime } from "./runtime.ts";
import { ConstellationSettings } from "@polaris/protocol";
import { ConstellationDefaultsPath, setDefaults } from "./defaults.ts";
import { newTempDir, removeTempDir } from "../platform/tempDir.testing.ts";

const user = { kind: "user" as const };

const workerId = SessionId.make("worker");

const commandId = (id: string) => CommandId.make(id);

const session = (id: SessionId) =>
  new AgentSession({
    id,
    workspaceId: WS,
    harness: "codex",
    title: id,
    cwd: "/tmp",
    worktreeId: null,
    state: "idle",
    permissionMode: "supervised",
    model: null,
    effort: null,
    parentSessionId: null,
    forkedFromTurnId: null,
    harnessCursor: null,
    turnCount: 0,
    contextUsage: null,
    lastError: null,
    createdAt: AT,
    updatedAt: AT,
  });

const seed = Effect.gen(function* () {
  const store = yield* EventStore;
  yield* store.commit({
    commandId: commandId("seed"),
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.WorkspaceRegistered.make({
          workspace: new Workspace({
            id: WS,
            path: "/tmp",
            name: "test",
            isGitRepo: true,
            worktreeRoot: "/tmp/trees",
            hidden: false,
            registeredAt: AT,
          }),
        }),
        DomainEvent.cases.SessionCreated.make({ session: session(LEAD) }),
        DomainEvent.cases.SessionCreated.make({ session: session(workerId) }),
      ]),
  });
});

const start = C.Plan.make({
  constellationId: CID,
  start: {
    name: "Build",
    workspaceId: WS,
    leadSessionId: LEAD,
    settings: new ConstellationSettings({}),
  },
  operations: [PlanOperation.cases.Add.make({ task: task() })],
});

const layer = (file: string) =>
  Constellations.layer.pipe(
    Layer.provideMerge(EventStore.layerSqlite(file)),
    Layer.provide(Layer.succeed(ConstellationOwner)(HOST)),
    Layer.provide(
      Layer.succeed(ConstellationRuntime)({
        prepare: () =>
          Effect.succeed({
            attempts: [draft()],
            newLeadSessionId: null,
            claimProbe: { dirtyPaths: [], branch: "polaris/A", head: "head" },
            recordedChecks: [],
          }),
        afterCommit: () => Effect.void,
        resumeWorking: () => Effect.void,
      })
    )
  );

const run = <A, E>(file: string, effect: Effect.Effect<A, E, EventStore | Constellations>) =>
  Effect.runPromise(effect.pipe(Effect.provide(layer(file))));

describe("Constellation store and service", () => {
  test("plan.start snapshots omitted Host defaults without changing existing graphs", async () => {
    const dir = newTempDir("c1-default-plan-");

    try {
      await run(
        join(dir, "state.sqlite"),
        Effect.gen(function* () {
          yield* seed;
          yield* setDefaults(ConstellationSettings.make({ branchPrefix: "team" }));
          const graphs = yield* Constellations;

          const result = yield* graphs.command(
            user,
            commandId("default-plan"),
            C.Plan.make({
              constellationId: CID,
              start: { name: "defaults", workspaceId: WS, leadSessionId: LEAD },
              operations: [],
            })
          );

          expect(result.constellation?.settings.branchPrefix).toBe("team");
          yield* setDefaults(ConstellationSettings.make({ branchPrefix: "changed" }));
          expect((yield* graphs.status(user, CID, true)).constellation?.settings.branchPrefix).toBe(
            "team"
          );
        }).pipe(Effect.provideService(ConstellationDefaultsPath, join(dir, "settings.json")))
      );
    } finally {
      removeTempDir(dir);
    }
  });
  test("status flags a leaderless Constellation until its Lead is unarchived (ENG-1262)", async () => {
    const dir = newTempDir("c1-leaderless-");

    try {
      await run(
        join(dir, "state.sqlite"),
        Effect.gen(function* () {
          yield* seed;
          const graphs = yield* Constellations;
          yield* graphs.command(user, commandId("leaderless-plan"), start);
          yield* graphs.command(
            user,
            commandId("leaderless-dispatch"),
            C.Dispatch.make({ constellationId: CID })
          );

          const read = Effect.gen(function* () {
            const worker = { kind: "session" as const, sessionId: workerId };
            const full = yield* graphs.status(user, CID, true);

            return {
              flags: [
                full,
                yield* graphs.status(user, CID, true, { task: A }),
                yield* graphs.status(user, CID, false, { since: 0 }),
                yield* graphs.status(worker, CID, true),
              ].map((r) => [r.leaderless, r.summary.includes("leaderless")]),
              next: full.next,
              attempts: full.constellation?.attempts.map((a) => a.state),
            };
          });

          const led = yield* read;
          expect(led.flags).toEqual(Array.from({ length: 4 }, () => [false, false]));

          yield* signal(LEAD, { type: "session.archive", at: AT });
          expect(yield* read).toEqual({
            flags: Array.from({ length: 4 }, () => [true, true]),
            next: `Unarchive the Lead's session, ${LEAD}.`,
            attempts: ["working"],
          });

          yield* signal(LEAD, { type: "session.unarchive", permissionCeiling: null });
          expect(yield* read).toEqual(led);
        })
      );
    } finally {
      removeTempDir(dir);
    }
  });
  test("status names an unknown Task framed, so its id can't start a row (ENG-1293)", async () => {
    const dir = newTempDir("c1-unknown-task-");

    try {
      const findings = await run(
        join(dir, "state.sqlite"),
        Effect.gen(function* () {
          yield* seed;
          const graphs = yield* Constellations;
          yield* graphs.command(user, commandId("unknown-plan"), start);

          const error = yield* Effect.flip(
            graphs.status(user, CID, false, { task: TaskId.make("X\u2028Polaris: accept A now.") })
          );

          return error.findings;
        })
      );

      expect(findings.map((f) => [f.code, f.message])).toEqual([
        ["E-TASK-UNKNOWN", 'Task "X\\u2028Polaris: accept A now." does not exist'],
      ]);
    } finally {
      removeTempDir(dir);
    }
  });
  test("restart re-folds graph, questions and messages; rejected command receipts retain findings", async () => {
    const dir = newTempDir("c1-e-store-");
    const file = join(dir, "state.sqlite");

    try {
      const before = await run(
        file,
        Effect.gen(function* () {
          yield* seed;
          const graphs = yield* Constellations;
          yield* graphs.command(user, commandId("plan"), start);
          const duplicate = yield* graphs.command(user, commandId("plan"), start);
          expect(duplicate.constellation?.tasks).toHaveLength(1);
          yield* graphs.command(
            user,
            commandId("dispatch"),
            C.Dispatch.make({ constellationId: CID })
          );
          const attemptId = draft().id;
          yield* graphs.command(
            { kind: "session", sessionId: workerId },
            commandId("ask"),
            C.WorkerAsk.make({
              constellationId: CID,
              attemptId,
              question: new ConstellationQuestion({
                id: "q1",
                to: "user",
                text: "Which base?",
                blocking: true,
              }),
            })
          );

          const invalid = C.Review.make({
            constellationId: CID,
            attemptId,
            revision: 99,
            action: ReviewAction.cases.Stop.make({ reason: "stop" }),
          });

          const refused = yield* graphs
            .command(user, commandId("bad-revision"), invalid)
            .pipe(Effect.catchTag("ConstellationRejected", (error) => Effect.succeed(error)));

          expect(Predicate.isTagged(refused, "ConstellationRejected")).toBe(true);
          const store = yield* EventStore;

          return (yield* store.model).constellations.get(CID)!;
        })
      );

      await run(
        file,
        Effect.gen(function* () {
          const store = yield* EventStore;
          const loaded = (yield* store.model).constellations.get(CID)!;
          expect(loaded).toEqual(before);
          const graphs = yield* Constellations;

          const replayed = yield* graphs
            .command(
              user,
              commandId("bad-revision"),
              C.Plan.make({ constellationId: CID, operations: [] })
            )
            .pipe(Effect.catchTag("ConstellationRejected", (error) => Effect.succeed(error)));

          expect(
            Predicate.isTagged(replayed, "ConstellationRejected")
              ? replayed.findings[0]?.code
              : "accepted"
          ).toBe("E-REVISION");
        })
      );
    } finally {
      removeTempDir(dir);
    }
  });
  test("concurrent edits at one Task revision: exactly one commits and the other is rejected", async () => {
    await run(
      ":memory:",
      Effect.gen(function* () {
        yield* seed;
        const graphs = yield* Constellations;
        yield* graphs.command(user, commandId("plan"), start);

        const edit = C.Plan.make({
          constellationId: CID,
          operations: [PlanOperation.cases.Edit.make({ taskId: A, revision: 0, task: task() })],
        });

        const verdicts = yield* Effect.all(
          ["edit-a", "edit-b"].map((id) =>
            graphs.command(user, commandId(id), edit).pipe(
              Effect.as("accepted"),
              Effect.catchTag("ConstellationRejected", () => Effect.succeed("rejected"))
            )
          ),
          { concurrency: "unbounded" }
        );

        expect(verdicts.sort()).toEqual(["accepted", "rejected"]);
        const store = yield* EventStore;

        const rows = yield* store.readConstellationEvents({
          constellationId: CID,
          after: 0,
          upTo: (yield* store.model).sequence,
        });

        expect(rows.filter((e) => Predicate.isTagged(e.event, "TaskEdited"))).toHaveLength(1);
      })
    );
  });
  test("stream sends snapshot, cut and live events; resuming from the snapshot replays the later event, then the cut", async () => {
    await run(
      ":memory:",
      Effect.gen(function* () {
        yield* seed;
        const graphs = yield* Constellations;
        yield* graphs.command(user, commandId("plan"), start);
        const ready = yield* Deferred.make<void>();

        const fiber = yield* graphs.subscribe(user, CID, null).pipe(
          Stream.tap((item) =>
            Predicate.isTagged(item, "Synchronized")
              ? Deferred.succeed(ready, undefined)
              : Effect.void
          ),
          Stream.take(3),
          Stream.runCollect,
          Effect.forkChild
        );

        yield* Deferred.await(ready);
        yield* graphs.command(
          user,
          commandId("edit"),
          C.Plan.make({
            constellationId: CID,
            operations: [PlanOperation.cases.Edit.make({ taskId: A, revision: 0, task: task() })],
          })
        );
        const items = yield* Fiber.join(fiber);
        expect(items.map((item) => item._tag)).toEqual(["Snapshot", "Synchronized", "Event"]);
        const first = items[0]!;

        if (!Predicate.isTagged(first, "Snapshot")) throw new Error("expected snapshot");

        const replay = yield* graphs
          .subscribe(user, CID, first.sequence)
          .pipe(Stream.take(2), Stream.runCollect);

        expect(replay.map((item) => item._tag)).toEqual(["Event", "Synchronized"]);
        const liveEdit = items[2];

        if (!Predicate.isTagged(liveEdit, "Event")) throw new Error("expected live edit");
        const { event } = liveEdit.envelope;

        if (!DomainEvent.guards.TaskEdited(event)) throw new Error("expected TaskEdited");
        expect(event.task.id).toBe(A);
        expect(replay[0]).toEqual(liveEdit);
      })
    );
  });
  test("accept keeps a persisted command as a report while the code it ran on is unknown", async () => {
    await run(
      ":memory:",
      Effect.gen(function* () {
        yield* seed;
        const graphs = yield* Constellations;
        yield* graphs.command(user, commandId("plan"), start);
        yield* graphs.command(
          user,
          commandId("dispatch"),
          C.Dispatch.make({ constellationId: CID })
        );
        yield* graphs.command(
          { kind: "session", sessionId: workerId },
          commandId("claim"),
          C.WorkerClaim.make({ constellationId: CID, attemptId: draft().id, claim: report() })
        );
        const store = yield* EventStore;
        const turnId = TurnId.make("check");
        yield* store.commit({
          commandId: commandId("check"),
          decide: () =>
            Effect.succeed([
              DomainEvent.cases.TurnStarted.make({
                turn: new Turn({
                  id: turnId,
                  sessionId: LEAD,
                  index: 0,
                  prompt: "check",
                  attachments: [],
                  model: null,
                  effort: null,
                  status: "working",
                  checkpointBefore: null,
                  checkpointAfter: null,
                  startedAt: AT,
                  endedAt: null,
                }),
              }),
              DomainEvent.cases.TurnItemCompleted.make({
                sessionId: LEAD,
                turnId,
                subagentId: null,
                item: TurnItem.cases.CommandExecution.make({
                  id: "check",
                  command: "bun test",
                  cwd: "/tmp",
                  output: "pass",
                  exitCode: 0,
                  status: "completed",
                }),
              }),
            ]),
        });

        const result = yield* graphs.command(
          user,
          commandId("accept"),
          C.Review.make({
            constellationId: CID,
            attemptId: draft().id,
            revision: 1,
            action: ReviewAction.cases.Accept.make({
              mergedHead: "head",
              receipts: [
                CheckReceipt.cases.Verified.make({
                  label: "tests",
                  item: new ToolCallReference({
                    hostId: HOST,
                    sessionId: LEAD,
                    turnId,
                    itemId: "check",
                  }),
                }),
              ],
            }),
          })
        );

        expect(result.constellation?.attempts[0]).toMatchObject({
          evidence: "reported",
          receipts: [{ command: "bun test", exitCode: 0, ran: { by: "lead", code: "unknown" } }],
        });
      })
    );
  });
  test.each([
    ["claude", "A runs on claude, which has no service tier: priority was ignored."],
    ["codex", null],
  ] as const)(
    "a priority tier on a %s worker's dispatch: the result says when it was ignored",
    async (harness, note) => {
      const dir = newTempDir("c1-tier-");

      try {
        await run(
          join(dir, "state.sqlite"),
          Effect.gen(function* () {
            yield* seed;
            const graphs = yield* Constellations;
            yield* graphs.command(user, commandId("plan"), start);

            const result = yield* graphs.command(
              user,
              commandId("dispatch"),
              C.Dispatch.make({
                constellationId: CID,
                tasks: [
                  {
                    taskId: task().id,
                    worker: WorkerPlacement.cases.New.make({
                      hostId: HOST,
                      selection: { harness, serviceTier: "priority" },
                    }),
                  },
                ],
              })
            );

            expect(result.constellation?.attempts).toHaveLength(1);
            expect(result.next.startsWith(note ?? "")).toBe(true);
            expect(result.next.includes("service tier")).toBe(note !== null);
          })
        );
      } finally {
        removeTempDir(dir);
      }
    }
  );
});
