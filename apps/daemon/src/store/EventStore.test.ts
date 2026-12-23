import { tempDir } from "../platform/tempDir.testing.ts";
import { describe, expect, mock, test } from "bun:test";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import {
  AgentSession,
  CommandId,
  CommandRejected,
  DomainEvent,
  Sequence,
  SessionId,
  Turn,
  TurnId,
  TurnItem,
  Workspace,
  WorkspaceId,
} from "@polaris/protocol";
import { Cause, Deferred, Effect, Exit, Fiber, Layer, Predicate, Stream } from "effect";
import { CommitResult, EventStore } from "./EventStore.ts";
import { DrainFixture } from "./commitOptions.ts";
import { patchTurn } from "./model.ts";

const run = <A, E>(
  filename: string,
  program: Effect.Effect<A, E, EventStore>,
  fixture?: typeof DrainFixture.Service
) =>
  Effect.runPromise(
    program.pipe(
      Effect.provide(
        EventStore.layerSqlite(filename).pipe(Layer.provide(Layer.succeed(DrainFixture)(fixture)))
      )
    )
  );

const at = "2026-09-28T00:00:00.000Z";

const wsId = WorkspaceId.make("ws-1");

const sId = SessionId.make("s-1");

const tId = TurnId.make("t-1");

const workspace = new Workspace({
  id: wsId,
  path: "/repo",
  name: "repo",
  isGitRepo: true,
  worktreeRoot: "/repo.worktrees",
  hidden: false,
  registeredAt: at,
});

/** `workspace` under another name. */
const workspaceNamed = (name: string) =>
  new Workspace({
    id: workspace.id,
    path: workspace.path,
    name,
    isGitRepo: workspace.isGitRepo,
    worktreeRoot: workspace.worktreeRoot,
    hidden: workspace.hidden,
    registeredAt: workspace.registeredAt,
  });

const session = new AgentSession({
  id: sId,
  workspaceId: wsId,
  harness: "claude",
  title: "t",
  cwd: "/repo",
  worktreeId: null,
  state: "starting",
  permissionMode: "supervised",
  model: null,
  effort: null,
  parentSessionId: null,
  forkedFromTurnId: null,
  harnessCursor: null,
  turnCount: 0,
  contextUsage: null,
  lastError: null,
  createdAt: at,
  updatedAt: at,
});

const turn = new Turn({
  id: tId,
  sessionId: sId,
  index: 0,
  prompt: "hi",
  attachments: [],
  model: null,
  effort: null,
  status: "working",
  checkpointBefore: null,
  checkpointAfter: null,
  startedAt: at,
  endedAt: null,
});

const seedId = CommandId.make("seed");

const seed = (store: EventStore["Service"]) =>
  store.commit({
    commandId: seedId,
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.WorkspaceRegistered.make({ workspace }),
        DomainEvent.cases.SessionCreated.make({ session }),
        DomainEvent.cases.TurnStarted.make({ turn }),
        DomainEvent.cases.TurnItemCompleted.make({
          sessionId: sId,
          turnId: tId,
          item: TurnItem.cases.AssistantMessage.make({ id: "m1", text: "hello" }),
          subagentId: null,
        }),
        DomainEvent.cases.SessionRenamed.make({ sessionId: sId, title: "Renamed" }),
      ]),
  });

describe("EventStore", () => {
  test("a closed store lets go of its database: another connection can take it exclusively", async () => {
    const file = join(tempDir("polaris-store-"), "state.sqlite");
    await run(
      file,
      Effect.flatMap(EventStore, (store) => seed(store))
    );

    // Leaving WAL needs every other connection gone; a lingering one is SQLITE_BUSY.
    const other = new Database(file);

    try {
      expect(other.query("PRAGMA journal_mode = DELETE").get()).toEqual({ journal_mode: "delete" });
    } finally {
      other.close();
    }
  });

  test("events, projections and receipt commit together and reload from disk", async () => {
    const file = join(tempDir("polaris-store-"), "state.sqlite");
    await run(
      file,
      Effect.gen(function* () {
        const store = yield* EventStore;
        const result = yield* seed(store);
        expect(result._tag).toBe("Committed");
        expect(result).toMatchObject({ sequence: 5 });
        const again = yield* seed(store);
        expect(again).toEqual(CommitResult.Duplicate({ sequence: Sequence.make(5) }));
      })
    );

    const readDisk = () => {
      using db = new Database(file, { readonly: true });

      return {
        events: db.query("SELECT * FROM events ORDER BY sequence").all(),
        receipts: db.query("SELECT * FROM command_receipts ORDER BY command_id").all(),
        workspaces: db.query("SELECT * FROM workspaces ORDER BY id").all(),
        sessions: db.query("SELECT * FROM sessions ORDER BY id").all(),
        turns: db.query("SELECT * FROM turns ORDER BY id").all(),
        items: db.query("SELECT * FROM turn_items ORDER BY sequence").all(),
      };
    };

    const beforeRetry = readDisk();
    expect(beforeRetry.events).toHaveLength(5);

    await run(
      file,
      Effect.gen(function* () {
        const store = yield* EventStore;

        const decide = mock(() =>
          Effect.succeed([
            DomainEvent.cases.SessionRenamed.make({ sessionId: sId, title: "Unexpected retry" }),
          ])
        );

        const retry = yield* store.commit({ commandId: seedId, decide });
        expect(decide).not.toHaveBeenCalled();
        expect(retry).toEqual(CommitResult.Duplicate({ sequence: Sequence.make(5) }));

        const model = yield* store.model;
        expect(model.sequence).toBe(5);
        expect(model.workspaces.get(wsId)).toEqual(workspace);
        const record = model.sessions.get(sId)!;
        expect(record.session.title).toBe("Renamed");
        // The seed carried a command id, so the rename counts as the user's.
        expect(record.titleLocked).toBe(true);
        // The fold numbers the Turn and keeps its reply's preview, and both survive the reload.
        expect(record.turns).toEqual([
          patchTurn(turn, { userTurnNumber: 1, replyPreview: "hello", workerAttemptId: null }),
        ]);
        const items = yield* store.readTurnItems({ turnIds: [tId], upTo: 5 });
        expect(items.get(tId)).toEqual([
          TurnItem.cases.AssistantMessage.make({ id: "m1", text: "hello" }),
        ]);
      })
    );
    expect(readDisk()).toEqual(beforeRetry);
  });

  test("a Turn item leaves its session's row unwritten; a change to the session rewrites it", async () => {
    const file = join(tempDir("polaris-store-"), "state.sqlite");
    await run(
      file,
      Effect.flatMap(EventStore, (store) => seed(store))
    );

    // Observe inserts and updates to `sessions` from any connection.
    const db = new Database(file);
    db.run("CREATE TABLE session_writes (id TEXT NOT NULL)");
    db.run(`CREATE TRIGGER session_inserted AFTER INSERT ON sessions
      BEGIN INSERT INTO session_writes VALUES (new.id); END`);
    db.run(`CREATE TRIGGER session_updated AFTER UPDATE ON sessions
      BEGIN INSERT INTO session_writes VALUES (new.id); END`);
    const written = () => db.query<{ id: string }, []>("SELECT id FROM session_writes").all();

    const item = (item: TurnItem) =>
      DomainEvent.cases.TurnItemCompleted.make({
        sessionId: sId,
        turnId: tId,
        item,
        subagentId: null,
      });

    try {
      const live = await run(
        file,
        Effect.gen(function* () {
          const store = yield* EventStore;
          yield* store.commit({
            commandId: null,
            decide: () =>
              Effect.succeed([
                item(
                  TurnItem.cases.Reasoning.make({
                    id: "r1",
                    text: "Hmm",
                    startedAt: null,
                    endedAt: null,
                  })
                ),
                item(TurnItem.cases.AssistantMessage.make({ id: "m2", text: "a later reply" })),
              ]),
          });

          return (yield* store.model).sessions.get(sId)!;
        })
      );

      expect(written()).toEqual([]);

      // Nothing was lost by not writing: the reload is the live record, the new preview included.
      const reloaded = await run(
        file,
        Effect.gen(function* () {
          const store = yield* EventStore;
          const record = (yield* store.model).sessions.get(sId)!;
          yield* store.commit({
            commandId: null,
            decide: () =>
              Effect.succeed([
                DomainEvent.cases.SessionRenamed.make({ sessionId: sId, title: "Again" }),
              ]),
          });

          return record;
        })
      );

      expect(reloaded).toEqual(live);
      expect(reloaded.turns[0]!.replyPreview).toBe("a later reply");
      expect(written()).toEqual([{ id: sId }]);
    } finally {
      db.close();
    }
  });

  test("the Host stream replay leaves out per-item events", async () => {
    await run(
      ":memory:",
      Effect.gen(function* () {
        const store = yield* EventStore;
        yield* seed(store);
        const host = yield* store.readEvents({ after: 0, upTo: 5, sessionId: null });
        expect(host.map((e) => e.event._tag)).toEqual([
          "WorkspaceRegistered",
          "SessionCreated",
          "TurnStarted",
          "SessionRenamed",
        ]);
        const sessionEvents = yield* store.readEvents({ after: 1, upTo: 5, sessionId: sId });
        expect(sessionEvents.map((e) => Number(e.sequence))).toEqual([2, 3, 4, 5]);
      })
    );
  });

  test("commits queued together are decided in order and settled one by one", async () => {
    const file = join(tempDir("polaris-store-"), "state.sqlite");
    await run(file, Effect.flatMap(EventStore, seed));

    const release = Deferred.makeUnsafe<void>();
    const again = CommandId.make("c-again");
    const rejected = CommandId.make("c-rejected");
    const rejection = new CommandRejected({ commandId: rejected, reason: "no" });
    const firstEvent = DomainEvent.cases.SessionRenamed.make({ sessionId: sId, title: "first" });
    const lastEvent = DomainEvent.cases.SessionRenamed.make({ sessionId: sId, title: "last" });

    await run(
      file,
      Effect.gen(function* () {
        const store = yield* EventStore;
        using db = new Database(file, { readonly: true });
        const seen: Array<number> = [];
        const diskAtLastDecision: Array<number> = [];

        const maxSequence = db.query<{ sequence: number }, []>(
          "SELECT MAX(sequence) AS sequence FROM events"
        );

        const launch = Effect.forkChild({ startImmediately: true });
        const unexpected = () => Effect.die("a duplicate must not decide");

        // Each child runs to the commit's receipt wait before the writer takes the batch.
        const first = yield* launch(
          store.commit({
            commandId: again,
            decide: (model) => {
              seen.push(model.sequence);

              return Effect.succeed([firstEvent]);
            },
          })
        );

        const duplicate = yield* launch(store.commit({ commandId: again, decide: unexpected }));

        const rejectedOnce = yield* launch(
          Effect.flip(store.commit({ commandId: rejected, decide: () => Effect.fail(rejection) }))
        );

        const rejectedAgain = yield* launch(
          Effect.flip(store.commit<CommandRejected>({ commandId: rejected, decide: unexpected }))
        );

        const died = yield* launch(
          Effect.exit(store.commit({ commandId: null, decide: () => Effect.die("boom") }))
        );

        const last = yield* launch(
          store.commit({
            commandId: null,
            decide: (model) => {
              seen.push(model.sequence);
              diskAtLastDecision.push(maxSequence.get()!.sequence);

              return Effect.succeed([lastEvent]);
            },
          })
        );

        yield* Deferred.succeed(release, undefined);

        const firstAck = yield* Fiber.join(first);
        expect(Predicate.isTagged(firstAck, "Committed") && firstAck.sequence).toBe(
          Sequence.make(6)
        );
        expect(yield* Fiber.join(duplicate)).toEqual(
          CommitResult.Duplicate({ sequence: Sequence.make(6) })
        );
        expect(yield* Fiber.join(rejectedOnce)).toEqual(rejection);
        expect(yield* Fiber.join(rejectedAgain)).toEqual(rejection);
        const defect = yield* Fiber.join(died);
        expect(Exit.isFailure(defect) && Cause.hasDies(defect.cause)).toBe(true);
        const lastAck = yield* Fiber.join(last);
        expect(Predicate.isTagged(lastAck, "Committed") && lastAck.sequence).toBe(Sequence.make(7));
        expect(seen).toEqual([5, 6]);
        expect(diskAtLastDecision).toEqual([5]);
        const model = yield* store.model;
        expect(model.sequence).toBe(7);
        expect(model.sessions.get(sId)!.session.title).toBe("last");
      }).pipe(Effect.ensuring(Deferred.succeed(release, undefined)), Effect.timeout("10 seconds")),
      { beforeTake: Deferred.await(release) }
    );

    await run(
      file,
      Effect.gen(function* () {
        const store = yield* EventStore;
        expect((yield* store.model).sessions.get(sId)?.session.title).toBe("last");
        const envelopes = yield* store.readEvents({ after: 5, upTo: 7, sessionId: sId });
        expect(
          envelopes.map(({ sequence, commandId, event }) => ({
            sequence: Number(sequence),
            commandId,
            event,
          }))
        ).toEqual([
          { sequence: 6, commandId: again, event: firstEvent },
          { sequence: 7, commandId: null, event: lastEvent },
        ]);
        expect(
          yield* store.commit({ commandId: again, decide: () => Effect.die("already written") })
        ).toEqual(CommitResult.Duplicate({ sequence: Sequence.make(6) }));

        const replay = yield* Effect.flip(
          store.commit<CommandRejected>({
            commandId: rejected,
            decide: () => Effect.die("already rejected"),
          })
        );

        expect(replay).toEqual(rejection);
      })
    );
  }, 60_000);

  test("a second id shares its command's receipt, across the batch and a reload", async () => {
    const file = join(tempDir("polaris-store-"), "state.sqlite");
    const main = CommandId.make("by-turn");

    const [caller, repeat, refused] = ["caller", "repeat", "refused"].map((id) =>
      CommandId.make(id)
    );

    const event = DomainEvent.cases.SessionRenamed.make({ sessionId: sId, title: "Once" });
    const rejection = new CommandRejected({ commandId: CommandId.make("no"), reason: "No" });

    await run(
      file,
      Effect.gen(function* () {
        const store = yield* EventStore;
        yield* seed(store);

        const commit = (alsoReceipt: CommandId | undefined) =>
          store.commit({ commandId: main, alsoReceipt, decide: () => Effect.succeed([event]) });

        const results = yield* Effect.all([commit(caller), commit(repeat), commit(caller)], {
          concurrency: "unbounded",
        });

        expect(results.map((r) => r._tag)).toEqual(["Committed", "Duplicate", "Duplicate"]);
        yield* Effect.flip(
          store.commit<CommandRejected>({
            commandId: CommandId.make("no"),
            alsoReceipt: refused,
            decide: () => Effect.fail(rejection),
          })
        );
        const reserved = yield* Effect.exit(commit(CommandId.make("a1:start")));
        expect(reserved._tag).toBe("Failure");
      })
    );

    await run(
      file,
      Effect.gen(function* () {
        const store = yield* EventStore;

        for (const commandId of [caller!, repeat!])
          expect(
            yield* store.commit({ commandId, decide: () => Effect.die("already written") })
          ).toEqual(CommitResult.Duplicate({ sequence: Sequence.make(6) }));

        expect(yield* store.hasCommandReceipt(refused!, "any")).toBe(false);
        expect((yield* store.model).sequence).toBe(Sequence.make(6));
      })
    );
  });

  test("a commit queued while the drain is ending is still written", async () => {
    const file = join(tempDir("polaris-store-"), "state.sqlite");
    const empty = Deferred.makeUnsafe<void>();
    const release = Deferred.makeUnsafe<void>();
    const commandId = CommandId.make("late-rename");
    const event = DomainEvent.cases.SessionRenamed.make({ sessionId: sId, title: "Late rename" });

    await run(
      file,
      Effect.gen(function* () {
        const store = yield* EventStore;
        yield* seed(store);
        yield* Deferred.await(empty);

        // The drain passed its final queue check, but still owns the writer flag.
        const late = yield* Effect.forkChild(
          store.commit({ commandId, decide: () => Effect.succeed([event]) }),
          {
            startImmediately: true,
          }
        );

        yield* Deferred.succeed(release, undefined);
        const lateAck = yield* Fiber.join(late);
        expect(Predicate.isTagged(lateAck, "Committed") && lateAck.sequence).toBe(Sequence.make(6));
      }).pipe(Effect.ensuring(Deferred.succeed(release, undefined)), Effect.timeout("10 seconds")),
      { afterEmpty: Effect.andThen(Deferred.succeed(empty, undefined), Deferred.await(release)) }
    );

    await run(
      file,
      Effect.gen(function* () {
        const store = yield* EventStore;
        const events = yield* store.readEvents({ after: 5, upTo: 6, sessionId: sId });
        expect(events).toMatchObject([{ sequence: 6, commandId, event }]);
        expect(
          yield* store.commit({ commandId, decide: () => Effect.die("already written") })
        ).toEqual(CommitResult.Duplicate({ sequence: Sequence.make(6) }));
      })
    );
  }, 60_000);

  test("subscribers hear of a batch only once it is committed", async () => {
    const file = join(tempDir("polaris-store-"), "state.sqlite");
    const commandId = CommandId.make("workspace-batch");
    const registered = DomainEvent.cases.WorkspaceRegistered.make({ workspace });

    const updated = DomainEvent.cases.WorkspaceUpdated.make({
      workspace: workspaceNamed("Updated"),
    });

    await run(
      file,
      Effect.scoped(
        Effect.gen(function* () {
          const store = yield* EventStore;
          using db = new Database(file, { readonly: true });

          const rows = db.query<{ sequence: number; command_id: string }, []>(
            "SELECT sequence, command_id FROM events ORDER BY sequence"
          );

          const receipt = db.query<{ sequence: number }, [string]>(
            "SELECT sequence FROM command_receipts WHERE command_id = ?"
          );

          const published: Array<{
            sequence: number;
            visible: ReturnType<typeof rows.all>;
            receipt: ReturnType<typeof receipt.get>;
            modelSequence: number;
          }> = [];

          const live = yield* store.subscribe({
            filter: (item) => {
              if (Predicate.isTagged(item, "Event")) {
                published.push({
                  sequence: item.envelope.sequence,
                  visible: rows.all(),
                  receipt: receipt.get(commandId),
                  modelSequence: Effect.runSync(store.model).sequence,
                });
              }

              return true;
            },
          });

          yield* store.commit({ commandId, decide: () => Effect.succeed([registered, updated]) });

          const visible = [
            { sequence: 1, command_id: commandId },
            { sequence: 2, command_id: commandId },
          ];

          expect(published).toEqual([
            { sequence: 1, visible, receipt: { sequence: 2 }, modelSequence: 2 },
            { sequence: 2, visible, receipt: { sequence: 2 }, modelSequence: 2 },
          ]);
          const received = yield* live.pipe(Stream.take(2), Stream.runCollect);

          const envelopes = received.flatMap((item) =>
            Predicate.isTagged(item, "Event") ? [item.envelope] : []
          );

          expect(envelopes).toMatchObject([
            { sequence: 1, commandId, event: registered },
            { sequence: 2, commandId, event: updated },
          ]);
        }).pipe(Effect.timeout("10 seconds"))
      )
    );
  }, 60_000);
});
