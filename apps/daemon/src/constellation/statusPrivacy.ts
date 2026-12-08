import {
  Attempt,
  type AttemptId,
  Claim,
  Constellation,
  ConstellationGraphSlice,
  ConstellationNotification,
  ConstellationProposal,
  ConstellationQuestion,
  ConstellationRejected,
  ConstellationResult,
  NotificationItem,
  OpenQuestion,
  type SessionId,
  TaskDefinition,
  TaskProjection,
  WorkerActivity,
  WorkerLiveness,
  WorkerWaiting,
} from "@polaris/protocol";
import { Effect, Match, Struct } from "effect";
import type { ConstellationBinding } from "../engine/constellation.inputs.ts";
import { readWithSessionPrivacy } from "../sharedMemory/crossSession.ts";
import type { EventStore } from "../store/EventStore.ts";
import { attemptData, graphData } from "./data.ts";

export const PRIVATE_WORKER_TEXT = "Private Worker text withheld.";

/** False leaves workflow metadata in place without sending the author's prose. */
export type WorkerText = (source: SessionId | undefined, hasText: boolean) => boolean;

export const allowsWorkerText = (
  allow: WorkerText | undefined,
  source: SessionId | undefined,
  hasText: boolean
) => allow?.(source, hasText) ?? true;

export const workerText = (
  allow: WorkerText | undefined,
  source: SessionId | undefined,
  text: string
) => (allowsWorkerText(allow, source, text !== "") ? text : PRIVATE_WORKER_TEXT);

export const withWorkerText = <A, E>(
  store: EventStore["Service"],
  binding: ConstellationBinding,
  read: (allow?: WorkerText) => Effect.Effect<A, E>,
  mode: "explicit" | "lookup" | "implicit" = "explicit"
) => {
  if (binding.kind === "user") return read();

  if (mode === "lookup") return read((source, hasText) => !hasText || source === binding.sessionId);

  // Command replies keep other Workers' fenced prose out, even when their graph is rendered.
  return readWithSessionPrivacy(
    store,
    mode === "implicit" ? null : binding.sessionId,
    ({ hides, copies }) =>
      read((source, hasText) => {
        if (!hasText || source === binding.sessionId) return true;

        if (source === undefined || hides(source)) return false;
        copies(source);

        return true;
      })
  );
};

export const hasClaimText = (claim: Claim) =>
  claim.summary !== "" ||
  claim.receipts.length > 0 ||
  claim.notDone.length > 0 ||
  claim.followups.length > 0 ||
  claim.questions.length > 0 ||
  claim.outsideArea.length > 0 ||
  claim.decisions.length > 0;

export const claimMetadata = (claim: Claim) =>
  new Claim({
    branch: claim.branch,
    head: claim.head,
    commits: claim.commits,
    receipts: [],
    notDone: [],
    followups: [],
    questions: [],
    outsideArea: [],
    decisions: [],
    summary: PRIVATE_WORKER_TEXT,
  });

const projectAttempt = (allow: WorkerText, attempt: Attempt) => {
  const { sessionId, claim, receipts, failedChecks, blockedReason } = attempt;

  const hasText =
    (claim != null && hasClaimText(claim)) ||
    receipts.length > 0 ||
    failedChecks.length > 0 ||
    blockedReason != null;

  if (allow(sessionId, hasText)) return attempt;

  return new Attempt({
    ...attemptData(attempt),
    claim: claim == null ? claim : claimMetadata(claim),
    receipts: [],
    failedChecks: [],
    blockedReason: blockedReason == null ? blockedReason : PRIVATE_WORKER_TEXT,
  });
};

export const attemptSource = (attempts: ReadonlyArray<Attempt>, id: AttemptId) =>
  attempts.find((a) => a.id === id)?.sessionId;

export const withheldQuestion = ({ id, to, blocking }: ConstellationQuestion) =>
  new ConstellationQuestion({ id, to, blocking, text: PRIVATE_WORKER_TEXT });

const questionText = (
  allow: WorkerText,
  source: SessionId | undefined,
  question: ConstellationQuestion
) => (allow(source, true) ? question : withheldQuestion(question));

const projectNotification = (
  notice: ConstellationNotification,
  allow: WorkerText,
  source: (id: AttemptId) => SessionId | undefined
) => {
  const item = Match.value(notice.item).pipe(
    Match.tag("Question", (item) =>
      NotificationItem.cases.Question.make({
        ...item,
        question: questionText(allow, source(item.attemptId), item.question),
      })
    ),
    Match.tag("Blocked", (item) =>
      NotificationItem.cases.Blocked.make({
        ...item,
        reason: workerText(allow, source(item.attemptId), item.reason),
      })
    ),
    Match.orElse((item) => item)
  );

  return new ConstellationNotification({ id: notice.id, queuedAt: notice.queuedAt, item });
};

const proposalMetadata = (task: TaskDefinition) =>
  new TaskDefinition({
    id: task.id,
    kind: task.kind,
    deps: task.deps,
    parent: task.parent,
    final: task.final,
    title: `Task ${task.id}`,
    brief: PRIVATE_WORKER_TEXT,
  });

const projectLiveness = (
  projection: TaskProjection,
  allow: WorkerText,
  source: (id: AttemptId) => SessionId | undefined
) => {
  const { latestAttemptId, liveness } = projection;

  if (liveness === null) return projection;

  const { current, waiting } = liveness;

  const hasText =
    (current?.command ?? "") !== "" ||
    (waiting?.on ?? "") !== "" ||
    (waiting?.tasks.some((task) => task.description !== "") ?? false);

  if (allow(latestAttemptId === null ? undefined : source(latestAttemptId), hasText))
    return projection;

  return new TaskProjection({
    ...Struct.omit(projection, ["liveness"]),
    liveness: new WorkerLiveness({
      ...Struct.omit(liveness, ["current", "waiting"]),
      current:
        current === null
          ? null
          : new WorkerActivity({
              ...Struct.omit(current, ["command"]),
              command: PRIVATE_WORKER_TEXT,
            }),
      ...(waiting == null
        ? Struct.pick(liveness, ["waiting"])
        : {
            waiting: new WorkerWaiting({
              since: waiting.since,
              until: waiting.until,
              on: waiting.on === null ? null : PRIVATE_WORKER_TEXT,
              tasks: waiting.tasks.map((task) => ({ ...task, description: "" })),
            }),
          }),
    }),
  });
};

export const projectStatus = (
  result: ConstellationResult,
  original: Constellation,
  allow: WorkerText | undefined
) => {
  const graph = result.constellation;

  if (allow === undefined || graph === null) return result;

  const source = (id: AttemptId) => attemptSource(original.attempts, id);

  return new ConstellationResult({
    summary: result.summary,
    next: result.next,
    revision: result.revision,
    sequence: result.sequence,
    projections: result.projections.map((projection) => projectLiveness(projection, allow, source)),
    constellation: new Constellation({
      ...graphData(graph),
      attempts: graph.attempts.map((attempt) => projectAttempt(allow, attempt)),
      openQuestions: graph.openQuestions.map(
        (open) =>
          new OpenQuestion({
            attemptId: open.attemptId,
            askedAt: open.askedAt,
            routedTo: open.routedTo,
            question: questionText(allow, source(open.attemptId), open.question),
          })
      ),
      pendingNotifications: graph.pendingNotifications.map((notice) =>
        projectNotification(notice, allow, source)
      ),
    }),
    proposals: result.proposals.map((proposal) =>
      allow(source(proposal.by), true)
        ? proposal
        : new ConstellationProposal({
            proposalId: proposal.proposalId,
            by: proposal.by,
            at: proposal.at,
            task: proposalMetadata(proposal.task),
          })
    ),
  });
};

export const projectRejection = (error: ConstellationRejected, allow: WorkerText | undefined) => {
  const graph = error.graph;

  if (allow === undefined || graph === null) return error;

  const access: WorkerText = error.findings.some((finding) => finding.code === "E-AUTHORITY")
    ? (_, hasText) => !hasText
    : allow;

  const source = (id: AttemptId) => attemptSource(graph.attempts, id);

  return new ConstellationRejected({
    findings: error.findings,
    revision: error.revision,
    graph: new ConstellationGraphSlice({
      constellationId: graph.constellationId,
      revision: graph.revision,
      tasks: graph.tasks,
      projections: graph.projections.map((projection) =>
        projectLiveness(projection, access, source)
      ),
      attempts: graph.attempts.map((attempt) => projectAttempt(access, attempt)),
    }),
  });
};
