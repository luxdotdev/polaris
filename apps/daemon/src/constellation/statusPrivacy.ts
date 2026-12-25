import {
  Attempt,
  type AttemptId,
  Claim,
  Constellation,
  type ConstellationCommand,
  ConstellationFinding,
  ConstellationGraphSlice,
  ConstellationNotification,
  ConstellationProposal,
  ConstellationQuestion,
  ConstellationRejected,
  ConstellationResult,
  Inspection,
  Loop,
  LoopReading,
  LoopRound,
  Task,
  NotificationItem,
  OpenQuestion,
  type SessionId,
  TaskDefinition,
  TaskProjection,
  TaskSweep,
  WorkerActivity,
  WorkerLiveness,
  WorkerWaiting,
  type ToolCallReference,
} from "@polaris/protocol";
import { Effect, Match, Predicate, Struct } from "effect";
import type { ConstellationBinding } from "../engine/constellation.inputs.ts";
import { readWithSessionPrivacy } from "../sharedMemory/crossSession.ts";
import type { ConstellationRecord } from "../store/constellation.ts";
import type { LoopSources, TextSources } from "./taskSources.ts";
import type { EventStore } from "../store/EventStore.ts";
import { rejectedHead, rejectedHeadMessage } from "./attempts.ts";
import { recordedItem } from "./claimDraft.ts";
import { claimCommitIds, hasClaimText } from "./claimText.ts";
import { attemptData, declaredTaskData, graphData } from "./data.ts";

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

export const allowsSources = (
  allow: WorkerText | undefined,
  sources: TextSources,
  hasText: boolean
) =>
  allow === undefined ||
  !hasText ||
  (sources === undefined ? allow(undefined, true) : sources.every((id) => allow(id, true)));

export const sourcedText = (allow: WorkerText | undefined, sources: TextSources, text: string) =>
  allowsSources(allow, sources, text !== "") ? text : PRIVATE_WORKER_TEXT;

/** The Constellation's name, or its id where the reader may not have the name. */
export const constellationName = (record: ConstellationRecord, allow?: WorkerText) =>
  allowsSources(allow, record.nameSources, true)
    ? record.graph.name
    : `Constellation ${record.graph.id}`;

const projectUntil = (allow: WorkerText, sources: LoopSources | undefined, until: Loop["until"]) =>
  "command" in until
    ? {
        ...until,
        command: sourcedText(allow, sources?.commands.get(until.command), until.command),
      }
    : until;

/** A command's output can repeat the command, so the two are shown or withheld together. */
export const projectReading = (
  allow: WorkerText | undefined,
  sources: LoopSources | undefined,
  reading: LoopReading
): LoopReading =>
  !LoopReading.guards.Command(reading) ||
  allowsSources(
    allow,
    sources?.commands.get(reading.command),
    reading.command !== "" || reading.summary !== ""
  )
    ? reading
    : LoopReading.cases.Command.make({
        ...reading,
        command: PRIVATE_WORKER_TEXT,
        summary: reading.exitCode === null ? PRIVATE_WORKER_TEXT : "",
      });

export const projectLoop = (
  allow: WorkerText | undefined,
  record: ConstellationRecord,
  loop: Loop
) => {
  if (allow === undefined) return loop;
  const sources = record.loopSources.get(loop.taskId);

  const reason = (text: string | null) =>
    text === null ? null : sourcedText(allow, sources?.reason, text);

  return new Loop({
    ...Struct.omit(loop, ["until", "rounds", "endedReason", "handedUpReason"]),
    until: projectUntil(allow, sources, loop.until),
    rounds: loop.rounds.map((round) =>
      round.reading === null
        ? round
        : new LoopRound({
            ...Struct.omit(round, ["reading"]),
            reading: projectReading(allow, sources, round.reading),
          })
    ),
    endedReason: reason(loop.endedReason),
    handedUpReason: reason(loop.handedUpReason),
  });
};

const projectSweep = (sweep: TaskSweep, text: (value: string) => string): TaskSweep =>
  TaskSweep.match(sweep, {
    Paired: (paired): TaskSweep =>
      TaskSweep.cases.Paired.make({
        ...paired,
        scope: text(paired.scope),
        pairs: paired.pairs.map((pair) =>
          pair.scope === undefined ? pair : { ...pair, scope: text(pair.scope) }
        ),
      }),
    Pair: (pair): TaskSweep => TaskSweep.cases.Pair.make({ ...pair, scope: text(pair.scope) }),
  });

const projectTaskText = (
  allow: WorkerText,
  record: ConstellationRecord | undefined,
  task: Task
) => {
  const sources = record?.taskSources.get(task.id);
  const text = (value: string) => sourcedText(allow, sources?.get(value), value);

  return new Task({
    ...declaredTaskData(task),
    revision: task.revision,
    canceled: task.canceled,
    title: text(task.title),
    brief: text(task.brief),
    criteria: task.criteria.map(text),
    area: task.area.map(text),
    group: task.group === null ? null : text(task.group),
    sweep: task.sweep === null ? null : projectSweep(task.sweep, text),
    loop:
      task.loop === null
        ? null
        : {
            ...task.loop,
            until: projectUntil(allow, record?.loopSources.get(task.id), task.loop.until),
          },
  });
};

export const inspectionReason = (inspection: Inspection, allow?: WorkerText) =>
  inspection.reason === null || inspection.state === "superseded"
    ? inspection.reason
    : workerText(allow, inspection.sessionId, inspection.reason);

const projectInspection = (inspection: Attempt["inspection"], allow: WorkerText) => {
  if (inspection == null) return inspection;
  const reason = inspectionReason(inspection, allow);

  const mergeRefusal =
    inspection.mergeRefusal == null
      ? inspection.mergeRefusal
      : workerText(allow, inspection.sessionId, inspection.mergeRefusal);

  return reason === inspection.reason && mergeRefusal === inspection.mergeRefusal
    ? inspection
    : new Inspection({
        ...Struct.omit(inspection, ["reason", "mergeRefusal"]),
        reason,
        mergeRefusal,
      });
};

export const handUpReason = (
  record: ConstellationRecord | undefined,
  attempt: Attempt,
  allow?: WorkerText
) =>
  attempt.handedUpReason === null
    ? null
    : workerText(allow, record?.handUpAuthors.get(attempt.id), attempt.handedUpReason);

export const outcomeReason = (
  record: ConstellationRecord | undefined,
  attempt: Attempt,
  reason: string | null,
  allow?: WorkerText
) => (reason === null ? null : sourcedText(allow, record?.outcomeSources.get(attempt.id), reason));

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

export const claimMetadata = (claim: Claim) =>
  new Claim({
    branch: claim.branch,
    head: claim.head,
    commits: claimCommitIds(claim),
    receipts: [],
    notDone: [],
    followups: [],
    questions: [],
    outsideArea: [],
    decisions: [],
    summary: PRIVATE_WORKER_TEXT,
  });

/** What an Accept added to the Claim's receipts came from whoever accepted, not the worker. */
const allowsAdded = (
  allow: WorkerText,
  { id, claim, receipts }: Attempt,
  record: ConstellationRecord | undefined
) =>
  allowsSources(
    allow,
    record?.outcomeSources.get(id),
    receipts.length > (claim?.receipts.length ?? 0)
  );

const allowsItem = (allow: WorkerText, item: ToolCallReference | undefined) =>
  item === undefined || allow(item.sessionId, true);

const acceptedReceipts = (allow: WorkerText, { claim, receipts }: Attempt, added: boolean) =>
  receipts.filter(
    (receipt, index) =>
      (index < (claim?.receipts.length ?? 0) || added) && allowsItem(allow, recordedItem(receipt))
  );

/** A failed check keeps its place in the count when its label is withheld. */
const acceptedFailures = ({ claim, failedChecks }: Attempt, added: boolean) =>
  added
    ? failedChecks
    : failedChecks.map((label) =>
        claim?.receipts.some((receipt) => receipt.label === label) ? label : PRIVATE_WORKER_TEXT
      );

const projectAttempt = (
  allow: WorkerText,
  attempt: Attempt,
  record: ConstellationRecord | undefined
) => {
  const { sessionId, claim, receipts, failedChecks, blockedReason } = attempt;

  const hasText =
    (claim != null && hasClaimText(claim)) ||
    receipts.length > 0 ||
    failedChecks.length > 0 ||
    blockedReason != null;

  const reason = outcomeReason(record, attempt, attempt.rejectionReason, allow);
  const settled = outcomeReason(record, attempt, attempt.settleReason, allow);
  const handedUpReason = handUpReason(record, attempt, allow);
  const inspection = projectInspection(attempt.inspection, allow);
  const visible = allow(sessionId, hasText);
  const added = allowsAdded(allow, attempt, record);
  const shownReceipts = visible ? acceptedReceipts(allow, attempt, added) : [];

  if (
    visible &&
    shownReceipts.length === receipts.length &&
    reason === attempt.rejectionReason &&
    settled === attempt.settleReason &&
    handedUpReason === attempt.handedUpReason &&
    inspection === attempt.inspection
  )
    return attempt;

  return new Attempt({
    ...attemptData(attempt),
    rejectionReason: reason,
    settleReason: settled,
    handedUpReason,
    inspection,
    claim: visible || claim == null ? claim : claimMetadata(claim),
    receipts: shownReceipts,
    failedChecks: visible ? acceptedFailures(attempt, added) : [],
    blockedReason: visible || blockedReason == null ? blockedReason : PRIVATE_WORKER_TEXT,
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
  source: (id: AttemptId) => SessionId | undefined,
  record: ConstellationRecord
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
    Match.tag("OperatorMessage", (item) =>
      NotificationItem.cases.OperatorMessage.make({
        ...item,
        text: sourcedText(allow, record.operatorSources.get(item.messageId), item.text),
      })
    ),
    Match.tag("QuestionAnswered", (item) =>
      NotificationItem.cases.QuestionAnswered.make({
        ...item,
        text: sourcedText(allow, record.operatorSources.get(notice.id), item.text),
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
  original: ConstellationRecord,
  allow: WorkerText | undefined
) => {
  const graph = result.constellation;

  if (allow === undefined || graph === null) return result;

  const source = (id: AttemptId) => attemptSource(original.graph.attempts, id);

  return new ConstellationResult({
    summary: result.summary,
    next: result.next,
    revision: result.revision,
    sequence: result.sequence,
    leaderless: result.leaderless,
    projections: result.projections.map((projection) => projectLiveness(projection, allow, source)),
    constellation: new Constellation({
      ...graphData(graph),
      name: constellationName(original, allow),
      loops: graph.loops.map((loop) => projectLoop(allow, original, loop)),
      tasks: graph.tasks.map((task) => projectTaskText(allow, original, task)),
      attempts: graph.attempts.map((attempt) => projectAttempt(allow, attempt, original)),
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
        projectNotification(notice, allow, source, original)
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

/** A retry finding repeats the earlier feedback; render it from the same projected Attempt. */
const projectedFindings = (
  error: ConstellationRejected,
  attempts: ReadonlyArray<Attempt>,
  command?: ConstellationCommand
) => {
  if (command === undefined || !Predicate.isTagged(command, "WorkerClaim")) return error.findings;
  const attempt = attempts.find((a) => a.id === command.attemptId);
  const head = command.claim.head;
  const prior = attempt === undefined ? undefined : rejectedHead({ attempts }, attempt, head);

  return error.findings.map((finding) =>
    finding.code !== "E-CLAIM-REJECTED-HEAD"
      ? finding
      : new ConstellationFinding({
          code: finding.code,
          fix: finding.fix,
          message:
            prior === undefined ? `Head ${head} was sent back` : rejectedHeadMessage(head, prior),
        })
  );
};

export const projectRejection = (
  error: ConstellationRejected,
  allow: WorkerText | undefined,
  record: ConstellationRecord | undefined,
  command?: ConstellationCommand
) => {
  const graph = error.graph;

  if (allow === undefined || graph === null) return error;

  const access: WorkerText = error.findings.some((finding) => finding.code === "E-AUTHORITY")
    ? (_, hasText) => !hasText
    : allow;

  const source = (id: AttemptId) => attemptSource(graph.attempts, id);
  const original = record?.graph.revision === graph.revision ? record : undefined;

  const attempts = graph.attempts.map((attempt) => projectAttempt(access, attempt, original));

  return new ConstellationRejected({
    findings: projectedFindings(error, attempts, command),
    revision: error.revision,
    graph: new ConstellationGraphSlice({
      constellationId: graph.constellationId,
      revision: graph.revision,
      tasks: graph.tasks.map((task) => projectTaskText(access, original, task)),
      projections: graph.projections.map((projection) =>
        projectLiveness(projection, access, source)
      ),
      attempts,
    }),
  });
};
