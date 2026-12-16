import { SqliteClient, SqliteMigrator } from "@effect/sql-sqlite-bun";
import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import {
  AgentSession,
  ApprovalDecision,
  ApprovalRequest,
  CommandId,
  DomainEvent,
  RequestId,
  SessionId,
  Turn,
  TurnId,
  WorkspaceId,
} from "@polaris/protocol";
import { Effect, Layer } from "effect";
import { tempDir } from "../../platform/tempDir.testing.ts";
import { EventStore } from "../EventStore.ts";
import { migrations } from "../migrations.ts";

const at = "2026-12-10T00:00:00.000Z";

const requestId = RequestId.make("request-1");

const owner = (id: string, title: string) => {
  const sessionId = SessionId.make(id);
  const turnId = TurnId.make(`${id}-turn`);

  const session = new AgentSession({
    id: sessionId,
    workspaceId: WorkspaceId.make("workspace-1"),
    harness: "claude",
    title: id,
    cwd: "/repo",
    worktreeId: null,
    state: "working",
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
    id: turnId,
    sessionId,
    index: 0,
    prompt: "Run the checks",
    attachments: [],
    model: null,
    effort: null,
    status: "working",
    checkpointBefore: null,
    checkpointAfter: null,
    startedAt: at,
    endedAt: null,
  });

  const request = new ApprovalRequest({
    id: requestId,
    sessionId,
    turnId,
    kind: "command",
    title,
    detail: null,
    options: [],
    openedAt: at,
  });

  return {
    request,
    events: [
      DomainEvent.cases.SessionCreated.make({ session }),
      DomainEvent.cases.TurnStarted.make({ turn }),
      DomainEvent.cases.ApprovalRequested.make({ request }),
    ],
  };
};

const first = owner("session-a", "Run unit tests");

const second = owner("session-b", "Run integration tests");

const commit = (id: string, events: ReadonlyArray<DomainEvent>) =>
  EventStore.use((store) =>
    store.commit({ commandId: CommandId.make(id), decide: () => Effect.succeed(events) })
  );

const pending = EventStore.use((store) =>
  Effect.map(store.model, (model) =>
    [first, second].map(({ request }) =>
      model.sessions.get(request.sessionId)?.pending.get(requestId)
    )
  )
);

const settlement = { sessionId: first.request.sessionId, requestId };

const settled = [
  DomainEvent.cases.ApprovalResolved.make({
    ...settlement,
    decision: ApprovalDecision.cases.Deny.make({ reason: null }),
    resolvedBy: "Test Client",
  }),
  DomainEvent.cases.ApprovalWithdrawn.make({
    ...settlement,
    withdrawnBy: "harness",
    reason: "Turn ended",
  }),
];

const run = <A, E>(file: string, program: Effect.Effect<A, E, EventStore>) =>
  Effect.runPromise(program.pipe(Effect.provide(EventStore.layerSqlite(file))));

for (const event of settled) {
  test(`${event._tag} removes only its owner's pending Approval across store restarts`, async () => {
    const file = join(tempDir("polaris-pending-approvals-"), "state.sqlite");
    await run(file, commit("seed", [...first.events, ...second.events]));

    expect(await run(file, pending)).toEqual([first.request, second.request]);

    await run(file, commit("settle", [event]));

    expect(await run(file, pending)).toEqual([undefined, second.request]);
  });
}

const APPROVAL_KEYS = 17;

/** Deletes the receipts of the Approval key migration and every later one; returns its name if present. */
const rewind = (file: string): ReadonlyArray<string> => {
  using db = new Database(file);

  const rewound = db
    .query<{ name: string }, [number]>(
      "DELETE FROM effect_sql_migrations WHERE migration_id >= ? RETURNING name"
    )
    .all(APPROVAL_KEYS);

  return rewound.map(({ name }) => name).filter((name) => name === "pending_approvals_by_session");
};

test("the Approval key migration preserves legacy data and can be run again", async () => {
  const file = join(tempDir("polaris-pending-approvals-migration-"), "state.sqlite");

  const legacyMigrations = SqliteMigrator.layer({
    loader: Effect.map(migrations, (entries) => entries.filter(([id]) => id !== APPROVAL_KEYS)),
  });

  const legacyStore = EventStore.layer.pipe(
    Layer.provide(legacyMigrations),
    Layer.provide(SqliteClient.layer({ filename: file }))
  );

  await Effect.runPromise(commit("legacy", first.events).pipe(Effect.provide(legacyStore)));
  // The Migrator runs only ids above the latest receipt; the later migrations are idempotent.
  expect(rewind(file)).toEqual([]);

  expect(await run(file, pending)).toEqual([first.request, undefined]);
  await run(file, commit("new", second.events));

  // Rewind the migration receipt to exercise the migration on an already upgraded table.
  expect(rewind(file)).toEqual(["pending_approvals_by_session"]);

  expect(await run(file, pending)).toEqual([first.request, second.request]);
});
