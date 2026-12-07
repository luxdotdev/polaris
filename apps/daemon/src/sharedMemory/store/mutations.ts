import type { Database } from "bun:sqlite";
import {
  type ForgetLessonInput,
  type ForgottenLesson,
  type Lesson,
  type LessonContent,
  type LessonRef,
  LessonRevision,
  LessonScope,
  type RequestId,
  type ReviseLessonInput,
} from "@polaris/protocol";
import { Match } from "effect";
import type {
  CreateLessonInput,
  LessonMutation,
  MemoryActor,
  MemoryAgent,
  MemoryApprovalChange,
  MemoryMutationReceipt,
} from "../service.ts";
import { memoryError } from "./errors.ts";
import { isGuarded, rememberGuard } from "./guards.ts";
import { insertLesson, readLesson, removeLesson, reviseLesson } from "./lessons.ts";
import {
  completeApproval,
  mutationRequest,
  replay,
  reserveApproval,
  reservedApproval,
  saveReceipt,
  type ApprovalFingerprint,
  type Request,
} from "./requests.ts";

const sourceFor = (actor: MemoryAgent) => {
  const { sourceTurn, sessionId } = actor.context;

  if (sourceTurn === null || sourceTurn.sessionId !== sessionId)
    throw memoryError("missing-source");

  return sourceTurn;
};

const authorizesWrite = (actor: MemoryActor) => {
  if (actor.kind === "agent") sourceFor(actor);
};

const approvedSource = (actor: MemoryAgent, source: ReturnType<typeof sourceFor>) => {
  if (source.sessionId !== actor.context.sessionId) throw memoryError("conflict");

  return source;
};

const checkGuard = (
  db: Database,
  actor: MemoryActor,
  content: LessonContent,
  except?: Lesson["id"]
) => {
  if (actor.kind === "agent" && isGuarded(db, actor.context.workspaceId, content, except)) {
    throw memoryError("protected");
  }
};

const existingVersion = (
  db: Database,
  actor: MemoryActor,
  { id, expectedRevision }: LessonRef
): Lesson => {
  const lesson = readLesson(db, id, actor);

  if (lesson === null) throw memoryError("not-found");

  if (lesson.revision !== expectedRevision) throw memoryError("conflict");

  return lesson;
};

const scopeWorkspace = Match.type<LessonScope>().pipe(
  Match.tagsExhaustive({
    Host: () => null,
    Workspace: ({ workspaceId }) => workspaceId,
  })
);

const applied = <A extends MemoryMutationReceipt>(
  db: Database,
  request: Request | null,
  value: A
): LessonMutation<A> => {
  saveReceipt(db, request, value);

  return { kind: "applied", value };
};

const approval = (
  db: Database,
  request: Request | null,
  actor: MemoryAgent,
  change: MemoryApprovalChange,
  fingerprint: ApprovalFingerprint
): LessonMutation<never> => {
  reserveApproval(db, request, actor, change, fingerprint);

  return { kind: "approval-required", change };
};

const contentOf = ({ title, body }: LessonContent): LessonContent => ({ title, body });

export const create = (
  db: Database,
  actor: MemoryAgent,
  input: CreateLessonInput,
  fingerprint: ApprovalFingerprint,
  now: string
): LessonMutation<Lesson> => {
  const sourceTurn = sourceFor(actor);
  const scope = input.scope ?? "workspace";
  const content = contentOf(input);

  const request = mutationRequest(actor, "create", input.requestId, [
    scope,
    content.title,
    content.body,
  ]);

  const previous = replay(db, request);

  if (previous !== null) return { kind: "replayed", value: previous };
  checkGuard(db, actor, content);

  if (scope === "host")
    return approval(
      db,
      request,
      actor,
      { kind: "create", scope, after: content, sourceTurn },
      fingerprint
    );

  return applied(
    db,
    request,
    insertLesson(db, { workspaceId: actor.context.workspaceId, content, sourceTurn, now })
  );
};

const applyRevision = (
  db: Database,
  actor: MemoryActor,
  before: Lesson,
  after: LessonContent,
  now: string
): Lesson => {
  const workspaceId = scopeWorkspace(before.scope);
  const revised = reviseLesson(db, before, workspaceId, after, actor, now);

  if (revised === null) throw memoryError("conflict");

  rememberGuard(db, workspaceId, before.id, before);

  if (revised.protection === "user-protected") rememberGuard(db, workspaceId, revised.id, revised);

  return revised;
};

const replayRevision = (
  db: Database,
  actor: MemoryActor,
  receipt: MemoryMutationReceipt
): LessonMutation<Lesson> => {
  if (actor.kind === "agent") return { kind: "replayed", value: receipt };
  const current = readLesson(db, receipt.id, actor);

  if (current === null || current.revision !== receipt.revision) throw memoryError("conflict");

  return { kind: "applied", value: current };
};

export const revise = (
  db: Database,
  actor: MemoryActor,
  input: ReviseLessonInput,
  fingerprint: ApprovalFingerprint,
  now: string
): LessonMutation<Lesson> => {
  authorizesWrite(actor);
  const after = contentOf(input);

  const request = mutationRequest(actor, "revise", input.requestId, [
    input.id,
    input.expectedRevision,
    after.title,
    after.body,
  ]);

  const previous = replay(db, request);

  if (previous !== null) return replayRevision(db, actor, previous);
  const before = existingVersion(db, actor, input);

  if (actor.kind === "agent" && before.protection === "user-protected") {
    return approval(db, request, actor, { kind: "revise", before, after }, fingerprint);
  }

  checkGuard(db, actor, after);

  return applied(db, request, applyRevision(db, actor, before, after, now));
};

const applyForget = (db: Database, before: Lesson): ForgottenLesson => {
  if (!removeLesson(db, before)) throw memoryError("conflict");
  rememberGuard(db, scopeWorkspace(before.scope), before.id, before);

  return { id: before.id, revision: LessonRevision.make(before.revision + 1) };
};

export const forget = (
  db: Database,
  actor: MemoryActor,
  input: ForgetLessonInput,
  fingerprint: ApprovalFingerprint
): LessonMutation<ForgottenLesson> => {
  authorizesWrite(actor);

  const request = mutationRequest(actor, "forget", input.requestId, [
    input.id,
    input.expectedRevision,
  ]);

  const previous = replay(db, request);

  if (previous !== null) return { kind: "applied", value: previous };
  const before = existingVersion(db, actor, input);

  if (actor.kind === "agent" && before.protection === "user-protected") {
    return approval(db, request, actor, { kind: "forget", before }, fingerprint);
  }

  return applied(db, request, applyForget(db, before));
};

const applyChange = (
  db: Database,
  actor: MemoryAgent,
  change: MemoryApprovalChange,
  now: string
): Lesson | ForgottenLesson => {
  if (change.kind === "create") {
    const sourceTurn = approvedSource(actor, change.sourceTurn);
    checkGuard(db, actor, change.after);

    return insertLesson(db, { workspaceId: null, content: change.after, sourceTurn, now });
  }

  const before = existingVersion(db, actor, {
    id: change.before.id,
    expectedRevision: change.before.revision,
  });

  if (before.protection !== "user-protected") throw memoryError("conflict");

  if (change.kind === "forget") return applyForget(db, before);
  checkGuard(db, actor, change.after, before.id);

  return applyRevision(db, actor, before, change.after, now);
};

export const applyApproved = (
  db: Database,
  actor: MemoryAgent,
  change: MemoryApprovalChange,
  requestId: RequestId,
  fingerprint: ApprovalFingerprint,
  now: string
): Lesson | ForgottenLesson => {
  sourceFor(actor);
  const reserved = reservedApproval(db, actor, change, requestId, fingerprint);

  if (reserved.kind === "replayed") return reserved.receipt;
  const result = applyChange(db, actor, change, now);

  completeApproval(db, reserved, result);

  return result;
};
