import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import {
  ApprovalDecision,
  ApprovalRequest,
  DomainEvent,
  EventEnvelope,
  OriginApproval,
  RequestId,
  Sequence,
  SessionId,
  Timestamp,
  TurnId,
} from "@polaris/protocol";
import { OriginApprovalStore } from "./store.ts";

const sessionId = SessionId.make("session");

const turnId = TurnId.make("turn");

const at = Timestamp.make("2026-12-23T12:00:00.000Z");

const sendFields = {
  origin: "https://api.example.com:443",
  method: "POST",
  path: "/v1/items",
  write: true,
} as const;

const send = new OriginApproval(sendFields);

// The exact tables and positional request insert used by the previous Daemon.
const openPreviousStore = (db: Database) => {
  db.exec(`CREATE TABLE IF NOT EXISTS origin_approval_cursor (id INTEGER PRIMARY KEY, seq INTEGER NOT NULL);
    INSERT OR IGNORE INTO origin_approval_cursor VALUES (1,0);
    CREATE TABLE IF NOT EXISTS origin_approval_requests (id TEXT PRIMARY KEY, session TEXT NOT NULL, origin TEXT NOT NULL, status TEXT NOT NULL, scope TEXT, reason TEXT);
    CREATE TABLE IF NOT EXISTS origin_approval_waiters (request TEXT NOT NULL, session TEXT NOT NULL, turn TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(request,session,turn));
    CREATE TABLE IF NOT EXISTS origin_approval_rules (origin TEXT PRIMARY KEY, scope TEXT NOT NULL);`);
};

const projectOnPrevious = (db: Database, id: RequestId, sequence: number) =>
  db.transaction(() => {
    db.query(
      "INSERT OR IGNORE INTO origin_approval_requests VALUES (?,?,?,'pending',NULL,NULL)"
    ).run(id, sessionId, send.origin);
    db.query("UPDATE origin_approval_cursor SET seq=? WHERE id=1").run(sequence);
  })();

const requestEvent = (id: RequestId, sequence: number) =>
  new EventEnvelope({
    sequence: Sequence.make(sequence),
    occurredAt: at,
    commandId: null,
    event: DomainEvent.cases.ApprovalRequested.make({
      request: new ApprovalRequest({
        id,
        sessionId,
        turnId,
        kind: "tool",
        title: "Allow this Send?",
        detail: null,
        options: [],
        openedAt: at,
        origin: send,
      }),
    }),
  });

const allowEvent = (requestId: RequestId, sequence: number, explicit = false) =>
  new EventEnvelope({
    sequence: Sequence.make(sequence),
    occurredAt: at,
    commandId: null,
    event: DomainEvent.cases.ApprovalResolved.make({
      sessionId,
      requestId,
      resolvedBy: "test",
      decision: ApprovalDecision.cases.Allow.make(
        explicit ? { remember: false, originScope: "reads-and-writes" } : { remember: false }
      ),
    }),
  });

test("the previous Daemon projects an Origin Approval after the new store has projected one", () => {
  using db = new Database(":memory:");
  const legacy = RequestId.make("legacy");
  const current = RequestId.make("current");
  const rolledBack = RequestId.make("rolled-back");
  openPreviousStore(db);
  projectOnPrevious(db, legacy, 1);

  const upgraded = new OriginApprovalStore(db);
  upgraded.apply([requestEvent(current, 2), allowEvent(current, 3)], 3);
  upgraded.join(current, sessionId, turnId);

  openPreviousStore(db);
  projectOnPrevious(db, rolledBack, 4);

  const reopened = new OriginApprovalStore(db);
  expect(reopened.cursor).toBe(4);
  expect(reopened.outcome(rolledBack, true)).toEqual({ status: "pending" });

  reopened.apply([allowEvent(rolledBack, 5, true)], 5);
  reopened.join(rolledBack, sessionId, turnId);
  expect(reopened.outcome(rolledBack, true)).toEqual({ status: "approved" });
  expect(reopened.consume(rolledBack, sessionId, turnId, send)).toBe(false);

  expect(
    reopened.consume(
      current,
      sessionId,
      turnId,
      new OriginApproval({ ...sendFields, path: "/v1/elsewhere" })
    )
  ).toBe(false);
  expect(reopened.consume(current, sessionId, turnId, send)).toBe(true);
  expect(reopened.consume(current, sessionId, turnId, send)).toBe(false);
});
