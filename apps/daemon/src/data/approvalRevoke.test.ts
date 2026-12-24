import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import {
  ApprovalDecision,
  DataSource,
  DomainEvent,
  type RequestId,
  Sequence,
} from "@polaris/protocol";
import { Context, Effect, Fiber, Layer, Predicate, Schema, type Scope } from "effect";
import { TestClock } from "effect/testing";
import { DataApprovalRequired } from "./approvalRequired.ts";
import { DataApprovals, dataApprovalsLayer } from "./approvals.ts";
import { ApprovalStore, targetOf } from "./approvalStore.ts";
import { DataDatabase } from "./database.ts";
import { approvalLayer, seedDataSession, started, startWaiting } from "./approvals.testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { isHostStreamEvent } from "../store/eventStreams.ts";
import { decideSession } from "../engine/session.ts";

const remote = new DataSource({
  id: "remote",
  name: "remote",
  engine: "postgres",
  host: "db.example",
  port: 5432,
  database: "app",
  user: "reader",
  locality: "remote",
  foundIn: { kind: "manual" },
  access: "needs-approval",
  writes: "off",
  label: { text: "", colour: "none" },
  reachable: true,
});

/** On a test clock: no approval wait runs out because the machine was slow. */
const run = <A, E>(program: Effect.Effect<A, E, DataApprovals | EventStore | Scope.Scope>) =>
  Effect.runPromise(
    Effect.scoped(program).pipe(Effect.provide(Layer.merge(approvalLayer(), TestClock.layer())))
  );

const request = Effect.gen(function* () {
  const approvals = yield* DataApprovals;
  const result = yield* Effect.flip(approvals.require(started.session.id, remote));

  if (!Predicate.isTagged(result, "DataApprovalRequired")) throw new Error(result.message);

  return result.approvalId;
});

/** The Allow the Host would decide for `id` now: an auto answer is never remembered. */
const allowNow = (id: RequestId, remember: boolean, dataScope: "target" | "server" = "target") =>
  Effect.gen(function* () {
    const model = yield* (yield* EventStore).model;

    return decideSession(model.sessions.get(started.session.id), {
      type: "approval.respond",
      requestId: id,
      decision: ApprovalDecision.cases.Allow.make({ remember, dataScope }),
      resolvedBy: "test",
    }).events;
  });

const commit = (events: Effect.Success<ReturnType<typeof allowNow>>) =>
  Effect.gen(function* () {
    yield* (yield* EventStore).commit({ commandId: null, decide: () => Effect.succeed(events) });
  });

test("a revoke withdraws the requests it covers: a late Allow for one is refused (V-380, V-383)", () =>
  run(
    Effect.gen(function* () {
      yield* seedDataSession;
      const approvals = yield* DataApprovals;
      const id = yield* request;
      const wait = yield* startWaiting(approvals.awaitApproval(id, 1000, started.session.id));

      yield* approvals.change(remote, undefined, true);

      expect(yield* Fiber.join(wait)).toMatchObject({ status: "denied" });
      const store = yield* EventStore;
      expect((yield* store.model).sessions.get(started.session.id)!.pending.size).toBe(0);
      // The Approve's ack came late; the answer sent for the user now finds nothing to allow.
      expect((yield* allowNow(id, false)).some(Predicate.isTagged("ApprovalResolved"))).toBe(false);
      expect(
        yield* Effect.flip(approvals.require(started.session.id, remote, started.turns[0]!.id, id))
      ).toBeInstanceOf(DataApprovalRequired);
      expect((yield* approvals.read(remote)).access).toBe("needs-approval");
    })
  ));

for (const remember of [false, true])
  test(`an Allow${remember ? " remembered" : ""} folded after a revoke allows nothing`, () =>
    run(
      Effect.gen(function* () {
        yield* seedDataSession;
        const approvals = yield* DataApprovals;
        const id = yield* request;
        // Decided before the revoke, committed after it: the projection orders them.
        const late = yield* allowNow(id, remember);

        yield* approvals.change(remote, undefined, true);
        yield* commit(late);

        expect(yield* approvals.awaitApproval(id, 5, started.session.id)).toMatchObject({
          status: "denied",
        });
        expect((yield* approvals.read(remote)).access).toBe("needs-approval");
      })
    ));

test("an Allow before the revoke stands until the revoke", () =>
  run(
    Effect.gen(function* () {
      yield* seedDataSession;
      const approvals = yield* DataApprovals;
      const id = yield* request;

      yield* commit(yield* allowNow(id, true));
      expect(yield* approvals.awaitApproval(id, 5, started.session.id)).toEqual({
        status: "approved",
      });
      expect((yield* approvals.read(remote)).access).toBe("approved");
      yield* approvals.change(remote, undefined, true);
      expect((yield* approvals.read(remote)).access).toBe("needs-approval");
    })
  ));

// The previous Daemon initializes this table and its cursor with positional SQL.
const openPreviousCursor = (db: Database) => {
  db.exec(`CREATE TABLE IF NOT EXISTS data_approval_cursor (id INTEGER PRIMARY KEY, seq INTEGER NOT NULL);
    INSERT OR IGNORE INTO data_approval_cursor VALUES (1,0);`);
};

test("the previous Daemon can reopen the Data Approval cursor after an upgrade", () => {
  using db = new Database(":memory:");
  openPreviousCursor(db);
  db.exec("UPDATE data_approval_cursor SET seq=41 WHERE id=1");

  const upgraded = new ApprovalStore(db);
  expect(upgraded.cursor).toBe(41);
  expect(upgraded.revokesLogged).toBe(false);
  upgraded.apply([], 42);
  upgraded.markRevokesLogged();

  openPreviousCursor(db);
  expect(db.query("SELECT seq FROM data_approval_cursor WHERE id=1").get()).toEqual({ seq: 42 });
  expect(new ApprovalStore(db).revokesLogged).toBe(true);
});

test("the previous Daemon can project a Data Approval request after an upgrade", () => {
  using db = new Database(":memory:");
  openPreviousCursor(db);
  db.exec(
    `CREATE TABLE IF NOT EXISTS data_approval_requests (id TEXT PRIMARY KEY, session TEXT NOT NULL, target TEXT NOT NULL, status TEXT NOT NULL, reason TEXT);`
  );
  const session = started.session.id;

  const projectOnPrevious = (id: string, sequence: number) =>
    db.transaction(() => {
      db.query("INSERT OR IGNORE INTO data_approval_requests VALUES (?,?,?,'pending',NULL)").run(
        id,
        session,
        JSON.stringify(targetOf(remote))
      );
      db.query("UPDATE data_approval_cursor SET seq=? WHERE id=1").run(sequence);
    })();

  projectOnPrevious("before-upgrade", 41);
  new ApprovalStore(db);
  projectOnPrevious("after-rollback", 42);

  const reopened = new ApprovalStore(db);
  expect(reopened.cursor).toBe(42);
  expect(reopened.readOutcome("before-upgrade", session)).toEqual({ status: "pending" });
  expect(reopened.readOutcome("after-rollback", session)).toEqual({ status: "pending" });
});

test("a projection rebuilt from the event log keeps the revoke (V-395)", () =>
  run(
    Effect.gen(function* () {
      yield* seedDataSession;
      const approvals = yield* DataApprovals;
      yield* commit(yield* allowNow(yield* request, true));
      yield* approvals.change(remote, undefined, true);

      // data.sqlite lost, or the Daemon stopped before it was written.
      const rebuilt = yield* Layer.build(
        Layer.fresh(dataApprovalsLayer).pipe(
          Layer.provide(Layer.fresh(DataDatabase.layerAt(":memory:"))),
          Layer.provide(Layer.succeed(EventStore, yield* EventStore))
        )
      );

      expect((yield* Context.get(rebuilt, DataApprovals).read(remote)).access).toBe(
        "needs-approval"
      );
    })
  ));

/** DataApprovals over `db` and this test's event log, as a Daemon starting on them has it. */
const startedOn = (db: Database) =>
  Effect.gen(function* () {
    const built = yield* Layer.build(
      Layer.fresh(dataApprovalsLayer).pipe(
        Layer.provide(Layer.succeed(DataDatabase, { db })),
        Layer.provide(Layer.succeed(EventStore, yield* EventStore))
      )
    );

    return Context.get(built, DataApprovals);
  });

const other = new DataSource({
  ...Schema.encodeSync(DataSource)(remote),
  id: "other",
  name: "other",
  host: "other.example",
});

const askOn = (approvals: DataApprovals["Service"], source: DataSource) =>
  Effect.gen(function* () {
    const result = yield* Effect.flip(approvals.require(started.session.id, source));

    if (!Predicate.isTagged(result, "DataApprovalRequired")) throw new Error(result.message);

    return result.approvalId;
  });

for (const scope of ["target", "server"] as const)
  test(`a ${scope} revoke an older Daemon kept out of the log is logged once, and a rebuild keeps it (V-395)`, () =>
    run(
      Effect.gen(function* () {
        yield* seedDataSession;
        const store = yield* EventStore;
        const db = new Database(":memory:");
        const before = yield* startedOn(db);
        yield* commit(yield* allowNow(yield* askOn(before, remote), true, scope));
        yield* commit(yield* allowNow(yield* askOn(before, other), true));
        yield* before.change(other, "ask");
        yield* before.read(remote);

        // What that Daemon left: the rule gone from data.sqlite, and no sign of it in the log.
        db.exec("DELETE FROM data_approval_rules WHERE key LIKE '%db.example%'");
        db.exec("DROP TABLE data_approval_migration");

        const upgraded = yield* startedOn(db);
        expect((yield* upgraded.read(remote)).access).toBe("needs-approval");
        expect(yield* upgraded.read(other)).toMatchObject({ access: "approved", writes: "ask" });

        const { sequence } = yield* store.model;
        openPreviousCursor(db);
        const reupgraded = yield* startedOn(db);
        expect((yield* reupgraded.read(remote)).access).toBe("needs-approval");
        expect((yield* store.model).sequence).toBe(sequence);

        const rebuilt = yield* startedOn(new Database(":memory:"));
        expect((yield* rebuilt.read(remote)).access).toBe("needs-approval");
        expect((yield* rebuilt.read(other)).access).toBe("approved");

        // Approved again since, it stands: the late entry ends only what came before it.
        yield* commit(yield* allowNow(yield* askOn(upgraded, remote), true, scope));
        expect((yield* upgraded.read(remote)).access).toBe("approved");
        const again = yield* startedOn(new Database(":memory:"));
        expect((yield* again.read(remote)).access).toBe("approved");
      })
    ));

test("a late-logged revoke spares an approval recorded while it was being written (V-395)", () =>
  run(
    Effect.gen(function* () {
      yield* seedDataSession;
      const approvals = yield* DataApprovals;
      const store = yield* EventStore;
      const id = yield* request;
      const through = Sequence.make((yield* store.model).sequence);
      yield* commit(yield* allowNow(id, true));

      const endThrough = (upTo: Sequence) =>
        commit([
          DomainEvent.cases.DataAccessRevoked.make({
            target: targetOf(remote),
            earlier: { rule: "target", through: upTo },
          }),
        ]);

      yield* endThrough(through);
      expect((yield* approvals.read(remote)).access).toBe("approved");
      yield* endThrough(Sequence.make((yield* store.model).sequence));
      expect((yield* approvals.read(remote)).access).toBe("needs-approval");
    })
  ));

test("the Host numbers an approval after the request it answers, and before the next one a revoke leads to (V-496)", () =>
  run(
    Effect.gen(function* () {
      yield* seedDataSession;
      const approvals = yield* DataApprovals;
      const store = yield* EventStore;

      const askedAfter = Effect.gen(function* () {
        const id = yield* request;
        const record = (yield* store.model).sessions.get(started.session.id);

        return { id, after: record?.pending.get(id)?.afterSequence ?? Number.NaN };
      });

      const first = yield* askedAfter;
      yield* commit(yield* allowNow(first.id, true));
      const { approvedSequence = Number.NaN } = yield* approvals.read(remote);
      expect(approvedSequence).toBeGreaterThan(first.after);

      yield* approvals.change(remote, undefined, true);
      expect(yield* approvals.read(remote)).not.toHaveProperty("approvedSequence");
      expect((yield* askedAfter).after).toBeGreaterThan(approvedSequence);
    })
  ));

test("the revoke and the requests it withdraws are one commit", () =>
  run(
    Effect.gen(function* () {
      yield* seedDataSession;
      const store = yield* EventStore;
      yield* request;
      const before = (yield* store.model).sequence;
      yield* (yield* DataApprovals).change(remote, undefined, true);

      const after = yield* store.readEvents({
        after: before,
        upTo: (yield* store.model).sequence,
        sessionId: null,
        eventTypes: ["DataAccessRevoked", "ApprovalWithdrawn"],
        includeAllStreams: true,
      });

      expect(after.map(({ event }) => event._tag)).toEqual([
        "DataAccessRevoked",
        "ApprovalWithdrawn",
      ]);
      // No Client is sent it: older ones could not decode it.
      expect(isHostStreamEvent(after[0]!.event)).toBe(false);
    })
  ));
