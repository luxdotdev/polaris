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
  type WorkspaceId,
} from "@polaris/protocol";
import { Match, Predicate } from "effect";
import type {
  CreateLessonInput,
  LessonMutation,
  MemoryActor,
  MemoryAgent,
  MemoryApprovalChange,
  MemoryMutationReceipt,
} from "../service.ts";
import { memoryError } from "./errors.ts";
import { isGuarded, newGuardCount, rememberGuard } from "./guards.ts";
import { insertLesson, readLesson, removeLesson, reviseLesson } from "./lessons.ts";
import {
  checkRetainedBudget,
  checkRevisionSlot,
  checkSessionShare,
  checkWorkspaceShare,
  type MutationStore,
} from "./quota.ts";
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

const requiresAgentApproval = ({ scope, protection }: Lesson) =>
  Predicate.isTagged(scope, "Host") || protection === "user-protected";

const retainsGuards = (actor: MemoryActor, lesson: Lesson) =>
  actor.kind === "user" || requiresAgentApproval(lesson);

/** The Workspace whose share a write spends: the agent's own, or that of the lesson the owner edits. */
const payer = (actor: MemoryActor, lesson: Lesson) =>
  actor.kind === "agent" ? actor.context.workspaceId : scopeWorkspace(lesson.scope);

/** An answer about a saved lesson waits until its Agent Session is fenced (V-568). */
const fenceFirst = (actor: MemoryActor) => actor.kind === "agent" && actor.unfenced === true;

const applied = <A extends MemoryMutationReceipt>(
  store: MutationStore,
  request: Request | null,
  value: A,
  chargedTo: WorkspaceId | null
): LessonMutation<A> => {
  saveReceipt(store, request, value, chargedTo);

  return { kind: "applied", value };
};

/** The owner's own corrections always go through, even after agents spent the budget. */
const withinBudget = <A>(store: MutationStore, actor: MemoryActor, apply: () => A): A => {
  const result = apply();

  if (actor.kind === "agent") {
    checkSessionShare(store, actor.context.sessionId);
    checkWorkspaceShare(store, actor.context.workspaceId);
    checkRetainedBudget(store);
  }

  return result;
};

const approval = (
  store: MutationStore,
  request: Request | null,
  actor: MemoryAgent,
  change: MemoryApprovalChange,
  fingerprint: ApprovalFingerprint
): LessonMutation<never> => {
  const { db } = store;
  reserveApproval(store, request, actor, change, fingerprint);
  const scope = change.kind === "create" ? null : scopeWorkspace(change.before.scope);

  const guards =
    change.kind === "revise"
      ? newGuardCount(
          db,
          scope,
          change.before.id,
          change.before,
          change.before.protection === "user-protected" ? change.after : undefined
        )
      : 0;

  checkSessionShare(store, actor.context.sessionId);
  checkWorkspaceShare(store, actor.context.workspaceId, { guards: scope === null ? 0 : guards });
  checkRetainedBudget(store, { lessons: Number(change.kind === "create"), guards });

  return { kind: "approval-required", change };
};

const contentOf = ({ title, body }: LessonContent): LessonContent => ({ title, body });

export const create = (
  store: MutationStore,
  actor: MemoryAgent,
  input: CreateLessonInput,
  fingerprint: ApprovalFingerprint,
  now: string
): LessonMutation<Lesson> => {
  const { db } = store;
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
      store,
      request,
      actor,
      { kind: "create", scope, after: content, sourceTurn },
      fingerprint
    );

  return withinBudget(store, actor, () =>
    applied(
      store,
      request,
      insertLesson(db, { workspaceId: actor.context.workspaceId, content, sourceTurn, now }),
      actor.context.workspaceId
    )
  );
};

const applyRevision = (
  store: MutationStore,
  actor: MemoryActor,
  before: Lesson,
  after: LessonContent,
  now: string
): Lesson => {
  if (actor.kind === "agent") checkRevisionSlot(store, before.revision);
  const { db } = store;
  const workspaceId = scopeWorkspace(before.scope);
  const revised = reviseLesson(db, before, workspaceId, after, actor, now);

  if (revised === null) throw memoryError("conflict");

  if (retainsGuards(actor, before)) rememberGuard(db, workspaceId, before.id, before);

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
  store: MutationStore,
  actor: MemoryActor,
  input: ReviseLessonInput,
  fingerprint: ApprovalFingerprint,
  now: string
): LessonMutation<Lesson> => {
  const { db } = store;
  authorizesWrite(actor);
  const after = contentOf(input);

  const request = mutationRequest(actor, "revise", input.requestId, [
    input.id,
    input.expectedRevision,
    after.title,
    after.body,
  ]);

  const previous = replay(db, request);

  if (previous !== null && fenceFirst(actor)) return { kind: "fence-required" };

  if (previous !== null) return replayRevision(db, actor, previous);
  const before = existingVersion(db, actor, input);

  if (fenceFirst(actor)) return { kind: "fence-required" };

  if (actor.kind === "agent" && requiresAgentApproval(before)) {
    checkRevisionSlot(store, before.revision);

    return approval(store, request, actor, { kind: "revise", before, after }, fingerprint);
  }

  checkGuard(db, actor, after);

  return withinBudget(store, actor, () =>
    applied(store, request, applyRevision(store, actor, before, after, now), payer(actor, before))
  );
};

const applyForget = (db: Database, actor: MemoryActor, before: Lesson): ForgottenLesson => {
  if (!removeLesson(db, before)) throw memoryError("conflict");

  if (retainsGuards(actor, before))
    rememberGuard(db, scopeWorkspace(before.scope), before.id, before);

  return { id: before.id, revision: LessonRevision.make(before.revision + 1) };
};

export const forget = (
  store: MutationStore,
  actor: MemoryActor,
  input: ForgetLessonInput,
  fingerprint: ApprovalFingerprint
): LessonMutation<ForgottenLesson> => {
  const { db } = store;
  authorizesWrite(actor);

  const request = mutationRequest(actor, "forget", input.requestId, [
    input.id,
    input.expectedRevision,
  ]);

  const previous = replay(db, request);

  if (previous !== null && fenceFirst(actor)) return { kind: "fence-required" };

  if (previous !== null)
    return { kind: actor.kind === "agent" ? "replayed" : "applied", value: previous };
  const before = existingVersion(db, actor, input);

  if (fenceFirst(actor)) return { kind: "fence-required" };

  if (actor.kind === "agent" && requiresAgentApproval(before)) {
    return approval(store, request, actor, { kind: "forget", before }, fingerprint);
  }

  const result = applied(store, request, applyForget(db, actor, before), payer(actor, before));

  // A forget spends only what its lesson reserved, so it needs no room in the session's or Workspace's share.
  // Owner forget spends the deleted lesson's reserved charges, even in an oversized legacy store.
  if (actor.kind === "agent") checkRetainedBudget(store);

  return result;
};

const applyChange = (
  store: MutationStore,
  actor: MemoryAgent,
  change: MemoryApprovalChange,
  now: string
): Lesson | ForgottenLesson => {
  const { db } = store;

  if (change.kind === "create") {
    const sourceTurn = approvedSource(actor, change.sourceTurn);
    checkGuard(db, actor, change.after);

    return insertLesson(db, { workspaceId: null, content: change.after, sourceTurn, now });
  }

  const before = existingVersion(db, actor, {
    id: change.before.id,
    expectedRevision: change.before.revision,
  });

  if (!requiresAgentApproval(before)) throw memoryError("conflict");

  if (change.kind === "forget") return applyForget(db, actor, before);
  checkGuard(db, actor, change.after, before.id);

  return applyRevision(store, actor, before, change.after, now);
};

export const applyApproved = (
  store: MutationStore,
  actor: MemoryAgent,
  change: MemoryApprovalChange,
  requestId: RequestId,
  fingerprint: ApprovalFingerprint,
  now: string
): Lesson | ForgottenLesson => {
  const { db } = store;
  sourceFor(actor);
  const reserved = reservedApproval(db, actor, change, requestId, fingerprint);

  if (reserved.kind === "replayed") return reserved.receipt;

  return withinBudget(store, actor, () => {
    const result = applyChange(store, actor, change, now);
    completeApproval(store, reserved, result);

    return result;
  });
};
