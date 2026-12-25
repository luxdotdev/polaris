import type { Database } from "bun:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { ForgottenLesson, Lesson, type RequestId, type WorkspaceId } from "@polaris/protocol";
import { Schema } from "effect";
import type {
  MemoryActor,
  MemoryAgent,
  MemoryApprovalChange,
  MemoryMutationReceipt,
} from "../service.ts";
import { memoryError } from "./errors.ts";
import { scopeToken } from "./lessons.ts";

type DigestPart = string | number | null;

export const digest = (value: ReadonlyArray<DigestPart>): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

const requestRow = Schema.Struct({
  input: Schema.String,
  pending: Schema.NullOr(Schema.String),
  lesson_id: Schema.NullOr(ForgottenLesson.fields.id),
  revision: Schema.NullOr(ForgottenLesson.fields.revision),
});

const decodeRow = Schema.decodeUnknownSync(requestRow);

type Operation = MemoryApprovalChange["kind"];

export type Request = { readonly key: string; readonly input: string };

const requestKey = (actor: MemoryActor, operation: Operation, requestId: RequestId) =>
  digest([
    actor.kind,
    actor.kind === "agent" ? actor.context.sessionId : null,
    actor.kind === "agent" ? actor.context.workspaceId : null,
    operation,
    requestId,
  ]);

export const mutationRequest = (
  actor: MemoryActor,
  operation: Operation,
  requestId: RequestId | undefined,
  input: ReadonlyArray<DigestPart>
): Request | null =>
  requestId === undefined
    ? null
    : { key: requestKey(actor, operation, requestId), input: digest(input) };

const readRequest = (db: Database, key: string) => {
  const row = db
    .query("SELECT input, pending, lesson_id, revision FROM requests WHERE key = ?")
    .get(key);

  return row === null ? null : decodeRow(row);
};

type Row = typeof requestRow.Type;

const receiptOf = (row: Row): MemoryMutationReceipt => {
  if (row.lesson_id === null || row.revision === null) throw memoryError("conflict");

  return { id: row.lesson_id, revision: row.revision };
};

export const replay = (db: Database, request: Request | null): MemoryMutationReceipt | null => {
  if (request === null) return null;
  const previous = readRequest(db, request.key);

  if (previous === null) return null;

  if (previous.input !== request.input) throw memoryError("conflict");

  return receiptOf(previous);
};

const contentParts = ({ title, body }: { readonly title: string; readonly body: string }) => [
  title,
  body,
];

const encodeLesson = Schema.encodeSync(Schema.fromJsonString(Lesson));

const changeDigest = (change: MemoryApprovalChange): string => {
  switch (change.kind) {
    case "create":
      return digest([
        change.kind,
        change.scope,
        change.sourceTurn.sessionId,
        change.sourceTurn.turnId,
        ...contentParts(change.after),
      ]);
    case "revise":
      return digest([change.kind, encodeLesson(change.before), ...contentParts(change.after)]);
    case "forget":
      return digest([change.kind, encodeLesson(change.before)]);
  }
};

export type ApprovalFingerprint = (actor: MemoryAgent, snapshot: string) => string;

export const approvalFingerprint = (): ApprovalFingerprint => {
  let lifetime: string | undefined;

  return (actor, snapshot) => {
    lifetime ??= randomUUID();

    return digest([lifetime, actor.context.sourceTurn?.turnId ?? null, snapshot]);
  };
};

export const reserveApproval = (
  db: Database,
  request: Request | null,
  actor: MemoryAgent,
  change: MemoryApprovalChange,
  fingerprint: ApprovalFingerprint
) => {
  const turn = actor.context.sourceTurn;

  if (request === null || turn === null) throw memoryError("conflict");

  const result = db
    .query(`
      INSERT INTO requests(key, input, pending, approval_turn, workspace) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(approval_turn) WHERE approval_turn IS NOT NULL DO NOTHING
    `)
    .run(
      request.key,
      request.input,
      fingerprint(actor, changeDigest(change)),
      digest([turn.sessionId, turn.turnId]),
      scopeToken(actor.context.workspaceId)
    );

  if (result.changes !== 1) throw memoryError("conflict");
};

export const saveReceipt = (
  db: Database,
  request: Request | null,
  receipt: MemoryMutationReceipt,
  chargedTo: WorkspaceId | null
) => {
  if (request === null) return;
  db.query(
    "INSERT INTO requests(key, input, lesson_id, revision, workspace) VALUES (?, ?, ?, ?, ?)"
  ).run(
    request.key,
    request.input,
    receipt.id,
    receipt.revision,
    chargedTo === null ? null : scopeToken(chargedTo)
  );
};

type LiveReservation = {
  readonly kind: "pending";
  readonly key: string;
  readonly snapshot: string;
};

type ApprovalRequest =
  | LiveReservation
  | { readonly kind: "replayed"; readonly receipt: MemoryMutationReceipt };

export const reservedApproval = (
  db: Database,
  actor: MemoryAgent,
  change: MemoryApprovalChange,
  requestId: RequestId,
  fingerprint: ApprovalFingerprint
): ApprovalRequest => {
  const key = requestKey(actor, change.kind, requestId);
  const previous = readRequest(db, key);

  if (previous === null) throw memoryError("conflict");
  const snapshot = changeDigest(change);

  if (previous.lesson_id === null) {
    if (previous.pending !== fingerprint(actor, snapshot)) throw memoryError("conflict");

    return { kind: "pending", key, snapshot };
  }

  if (previous.pending !== snapshot) throw memoryError("conflict");

  return { kind: "replayed", receipt: receiptOf(previous) };
};

export const completeApproval = (
  db: Database,
  reservation: LiveReservation,
  receipt: MemoryMutationReceipt
) => {
  // Replace the live-only fingerprint with the stable digest for receipt replay after restart.
  const result = db
    .query(`
      UPDATE requests SET pending = ?, lesson_id = ?, revision = ?, approval_turn = NULL
      WHERE key = ? AND lesson_id IS NULL
    `)
    .run(reservation.snapshot, receipt.id, receipt.revision, reservation.key);

  if (result.changes !== 1) throw memoryError("conflict");
};
