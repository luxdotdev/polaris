import {
  inspecting,
  isLeaderless,
  CheckReceipt,
  ConstellationEvent,
  type Task,
  type AttemptId,
  type Attempt,
  type EventEnvelope,
  type TaskDefinition,
  type TaskId,
} from "@polaris/protocol";
import { Match } from "effect";
import type { SessionRecord } from "../store/model.ts";
import { graphEvent, type ConstellationRecord } from "../store/constellation.ts";
import { frameInline as inline, frameText } from "./delivery/framing.ts";
import { receiptLine, recordedItem } from "./claimDraft.ts";
import { capacityBlocked, failureKindLabel } from "./failureKind.ts";
import { transitState } from "./heldMessages.ts";
import {
  leadDismissalLines,
  type LeadNames,
  loopEventLine,
  loopStatusLines,
} from "./loop/format.ts";
import { loopOf } from "./loop/model.ts";
import { navigatorDigestLine } from "./navigator/digest.ts";
import { childTasks, isParent } from "./parents.ts";
import { questionRef } from "./plan.ts";
import { activeAttempt, latestAttempt, projectTask } from "./projections.ts";
import { type HostSlots, phaseOf, phaseText, slotLine, workerLine } from "./slots.ts";
import { heldWait } from "./waiting.ts";
import { userName } from "./userName.ts";
import { sharedFilesWarning } from "./sharedFiles.ts";
import { agreementLines } from "./sweeps/index.ts";
import {
  eventTask,
  leadNamesOf,
  statusScope,
  type StatusScope,
  type StatusView,
} from "./statusView.ts";
import {
  allowsSources,
  allowsWorkerText,
  attemptSource,
  constellationName,
  PRIVATE_WORKER_TEXT,
  sourcedText,
  outcomeReason,
  handUpReason,
  inspectionReason,
  projectLoop,
  projectReading,
  type WorkerText,
  workerText,
} from "./statusPrivacy.ts";

/** Privacy decides first; withheld text is Polaris's own words and stays unquoted (ENG-1293). */
const shown = (text: string) => (text === PRIVATE_WORKER_TEXT ? text : inline(text));

const shownBlock = (text: string) => (text === PRIVATE_WORKER_TEXT ? text : frameText(text));

const firstLine = (text: string) => text.split("\n", 1)[0]?.trim() ?? "";

const proposalDetails = (task: TaskDefinition): ReadonlyArray<string> => [
  `  Kind: ${task.kind} · parent: ${task.parent === null ? "none" : inline(task.parent)} · group: ${task.group === null ? "none" : inline(task.group)}`,
  "  Brief:",
  ...frameText(task.brief)
    .split("\n")
    .map((line) => `    ${line}`),
  `  Dependencies: ${task.deps.map(inline).join(", ") || "none"}`,
  `  Area: ${task.area.map(inline).join(", ") || "none"}`,
  "  Criteria:",
  ...task.criteria.map((criterion) => `    ${inline(criterion)}`),
];

const prefix = (glob: string) => glob.split(/[?*[{]/, 1)[0] ?? "";

export const areaWarnings = (record: ConstellationRecord): ReadonlyArray<string> => {
  const working = record.graph.tasks.filter(
    (task) => latestAttempt(record.graph, task.id)?.state === "working"
  );

  const warnings: Array<string> = [];

  for (const [i, task] of working.entries())
    for (const peer of working.slice(i + 1)) {
      if (
        task.area.some((a) =>
          peer.area.some((b) => prefix(a).startsWith(prefix(b)) || prefix(b).startsWith(prefix(a)))
        )
      ) {
        warnings.push(`${task.id} and ${peer.id} may share an area`);
        continue;
      }

      const shared = sharedFilesWarning(task, peer);

      if (shared !== null) warnings.push(shared);
    }

  return warnings;
};

const reviewLines = (
  record: ConstellationRecord,
  attempt: Attempt,
  session?: SessionRecord,
  host?: HostSlots,
  allow?: WorkerText
): ReadonlyArray<string> => {
  const lines: Array<string> = [];

  if (attempt.approvedByUserAt !== null)
    lines.push(`  Approved by ${userName(attempt.reviewedBy, inline)} · awaiting merge.`);

  if (attempt.handedUpAt !== null) {
    const reason = handUpReason(record, attempt, allow);
    lines.push(`  Handed up to the user${reason === null ? "" : `: ${shown(reason)}`}`);
  }

  if (
    attempt.state === "working" &&
    attempt.nudgedAt !== null &&
    heldWait(record, attempt, session, host?.now ?? Date.now()) === null &&
    session !== undefined &&
    (session.session.state === "idle" || session.session.state === "dormant") &&
    session.session.updatedAt > attempt.nudgedAt
  )
    lines.push("  Stopped without claiming · nudged once.");
  else if (attempt.state === "working" && session !== undefined)
    lines.push(
      `  ${workerLine(record, attempt, session, host, (text) => workerText(allow, attempt.sessionId, text))}`
    );

  if (attempt.state === "blocked")
    lines.push(
      `  blocked${attempt.blockedOn.length === 0 ? " awaiting the Lead" : ` by ${attempt.blockedOn.join(", ")}`}: ${shown(workerText(allow, attempt.sessionId, attempt.blockedReason ?? ""))}`
    );

  return lines;
};

/** Evidence an Accept took from the Lead's own commands, said as such (V-103). */
const leadCheckLines = (attempt: Attempt, allow?: WorkerText) =>
  attempt.receipts.flatMap((receipt) => {
    const by = CheckReceipt.guards.Verified(receipt) ? receipt.ranBy : receipt.ran?.by;
    const item = recordedItem(receipt);

    return by === "lead" && item !== undefined
      ? [`  Check ${workerText(allow, item.sessionId, receiptLine(receipt))}`]
      : [];
  });

const claimCheckLines = (attempt: Attempt, allow?: WorkerText) =>
  (attempt.claim?.receipts ?? []).flatMap((receipt) =>
    recordedItem(receipt) !== undefined
      ? [`  Check ${workerText(allow, attempt.sessionId, receiptLine(receipt))}`]
      : []
  );

const failureLines = (
  record: ConstellationRecord,
  attempt: Attempt,
  allow?: WorkerText
): ReadonlyArray<string> => {
  if (attempt.failureKind !== "capacity" && attempt.state !== "failed" && attempt.state !== "lost")
    return [];
  const reason = outcomeReason(record, attempt, attempt.settleReason, allow);
  const details = reason === null ? "" : `: ${shown(reason)}`;

  return attempt.failureKind === "capacity"
    ? [`  ${capacityBlocked(attempt.resetsAt)}${details} · not redispatched automatically`]
    : [
        `  ${attempt.state}${attempt.failureKind === null ? "" : ` · ${failureKindLabel(attempt.failureKind)}`}${details}`,
      ];
};

const rejectionLines = (
  record: ConstellationRecord,
  task: Task,
  allow?: WorkerText
): ReadonlyArray<string> => {
  const lines: string[] = [];

  const previous = record.graph.attempts.findLast(
    (a) => a.taskId === task.id && a.state === "rejected"
  );

  if (previous !== undefined) {
    lines.push(
      `  Sent back attempt ${previous.id}${previous.rejectedBy === "user" ? ` by ${userName(previous.reviewedBy, inline)}` : ""}${previous.claim === null ? "" : ` · Claim ${previous.claim.head}`}`
    );

    const reason = outcomeReason(record, previous, previous.rejectionReason, allow);

    if (reason !== null) {
      const feedback = shownBlock(reason.trim()).split("\n");
      lines.push("  Review feedback:", ...feedback.slice(0, 3).map((line) => `    ${line}`));

      if (feedback.length > 3) lines.push("    …");
    }
  }

  return lines;
};

const attemptLines = (
  record: ConstellationRecord,
  attempt: Attempt,
  projection: ReturnType<typeof projectTask>,
  sessions?: ReadonlyMap<Attempt["sessionId"], SessionRecord>,
  host?: HostSlots,
  allow?: WorkerText
): ReadonlyArray<string> => {
  const retries = host?.providerRetries?.get(attempt.id);
  const lines: Array<string> = [];

  lines.push(
    `  ${attempt.id} · attempt revision ${attempt.revision}${attempt.round === null ? "" : ` · round ${attempt.round}`} · ${attempt.sessionId} · ${inline(attempt.branch)}${projection.stale ? " · host offline" : ""}${retries === undefined ? "" : ` · retried ${retries}× after provider error`}`
  );

  lines.push(...reviewLines(record, attempt, sessions?.get(attempt.sessionId), host, allow));
  lines.push(...failureLines(record, attempt, allow));

  for (const finding of attempt.acceptFindings)
    lines.push(`  Finding ${finding.code}: ${inline(finding.message)}: ${inline(finding.fix)}`);

  lines.push(...inspectionLines(attempt, allow));

  if (attempt.state === "accepted") lines.push(...leadCheckLines(attempt, allow));

  if (attempt.claim !== null && attempt.state === "review")
    lines.push(
      `  Claim ${attempt.claim.head} · ${attempt.claim.receipts.length} receipts · ${attempt.claim.notDone.length} not done${projection.branchFetched ? "" : " · branch not yet fetched"}: ${shown(workerText(allow, attempt.sessionId, attempt.claim.summary))}`,
      ...claimCheckLines(attempt, allow)
    );

  return lines;
};

const taskLines = (
  record: ConstellationRecord,
  task: Task,
  sessions?: ReadonlyMap<Attempt["sessionId"], SessionRecord>,
  host?: HostSlots,
  view: StatusView = {}
): ReadonlyArray<string> => {
  const graph = record.graph;
  const lines: Array<string> = [];
  const projection = projectTask(record, task);
  const attempt = latestAttempt(graph, task.id);
  const loop = loopOf(graph, task.id);

  lines.push(
    `${task.id} · ${shown(sourcedText(view.workerText, record.taskSources.get(task.id)?.get(task.title), task.title))} · ${task.kind}${task.final ? " · final: accepting it completes the Constellation" : ""} · ${projection.state} · task revision ${task.revision}${task.round === null ? "" : ` · round ${task.round}`}${projection.blockedBy.length === 0 ? "" : ` · waiting on ${projection.blockedBy.join(", ")}`}`
  );

  if (view.held?.tasks.has(task.id) === true)
    return [
      ...lines,
      `  Another pair of ${task.parent ?? "your review Task"}: its work is held from you until ${task.parent ?? "it"} settles.`,
    ];

  if (loop !== undefined)
    lines.push(
      ...loopStatusLines(
        projectLoop(view.workerText, record, loop),
        view.held?.readings?.(loop) === true,
        leadNamesOf(view)
      )
    );

  if (attempt !== undefined)
    lines.push(...attemptLines(record, attempt, projection, sessions, host, view.workerText));

  lines.push(...rejectionLines(record, task, view.workerText));

  lines.push(
    ...(view.held?.agreement(task.id) === true
      ? [`  Agreement: held from every agent until ${task.id} settles.`]
      : agreementLines(task, host?.agreements))
  );

  return lines;
};

/** Where the Claim's Inspection stands, while the Claim is in review. */
const inspectionLines = (attempt: Attempt, allow?: WorkerText): ReadonlyArray<string> => {
  const inspection = attempt.inspection;

  if (inspection == null || attempt.state !== "review") return [];

  return Match.value(inspection.state).pipe(
    Match.when("pending", () => [
      "  Inspection pending: an inspector is reading this Claim; it reaches you with the verdict.",
    ]),
    Match.when("approved", () => [
      `  Inspector approved: ${shown(inspectionReason(inspection, allow) ?? "")}${inspection.mergeRefusal == null ? "" : ` · not merged: ${shown(workerText(allow, inspection.sessionId, inspection.mergeRefusal))}`}`,
    ]),
    Match.when("lost", () => [
      `  Inspection ended without a verdict: ${shown(inspectionReason(inspection, allow) ?? "")}`,
    ]),
    Match.orElse(() => [])
  );
};

/** Tasks can share a group's text, so any author the reader may read shows it. */
const groupLine = (
  record: ConstellationRecord,
  group: string,
  tasks: ReadonlyArray<Task>,
  allow: WorkerText | undefined
) => {
  const visible = tasks.some((task) =>
    allowsSources(allow, record.taskSources.get(task.id)?.get(group), group !== "")
  );

  return `Group: ${visible ? inline(group) : PRIVATE_WORKER_TEXT}`;
};

const treeLines = (
  record: ConstellationRecord,
  scope: StatusScope | null,
  sessions?: ReadonlyMap<Attempt["sessionId"], SessionRecord>,
  host?: HostSlots,
  view: StatusView = {}
): ReadonlyArray<string> => {
  const lines: Array<string> = [];
  const shown = (task: Task) => scope === null || scope.shown(task.id);

  const roots = record.graph.tasks.filter(
    (task) =>
      shown(task) &&
      (task.parent === null || !record.graph.tasks.some((t) => t.id === task.parent && shown(t)))
  );

  const groups = [...new Set(roots.map((task) => task.group))];

  const append = (task: Task, depth: number) => {
    lines.push(
      ...taskLines(record, task, sessions, host, view).map((line) => `${"  ".repeat(depth)}${line}`)
    );

    for (const child of childTasks(record.graph.tasks, task.id).filter(shown))
      append(child, depth + 1);
  };

  for (const group of groups) {
    const members = roots.filter((task) => task.group === group);

    if (group !== null) lines.push(groupLine(record, group, members, view.workerText));

    for (const root of members) append(root, group === null ? 0 : 1);
  }

  return lines;
};

const scopedAttempt = (record: ConstellationRecord, scope: StatusScope, attemptId: string) => {
  const task = record.graph.attempts.find((a) => a.id === attemptId)?.taskId;

  return task !== undefined && scope.inScope(task);
};

const questionLines = (
  record: ConstellationRecord,
  inScope: (id: AttemptId) => boolean,
  allow: WorkerText | undefined
) =>
  record.graph.openQuestions
    .filter((q) => inScope(q.attemptId))
    .map(({ attemptId, question }) => {
      const attempt = record.graph.attempts.find((a) => a.id === attemptId);
      const route = `${attempt?.taskId ?? attemptId} · to ${question.to}${question.blocking ? " · blocking" : ""}`;

      return `Question ${questionRef(question.id)} · ${route}: ${shown(workerText(allow, attempt?.sessionId, question.text))}`;
    });

const proposalLines = (
  record: ConstellationRecord,
  inScope: (id: AttemptId) => boolean,
  allow: WorkerText | undefined
) =>
  [...record.proposals]
    .filter(([, p]) => inScope(p.by))
    .flatMap(([id, proposal]) => {
      const label = `Proposal ${id} · ${inline(proposal.task.id)} · by ${proposal.by}`;

      return allowsWorkerText(allow, attemptSource(record.graph.attempts, proposal.by), true)
        ? [`${label}: ${inline(proposal.task.title)}`, ...proposalDetails(proposal.task)]
        : [`${label}: ${PRIVATE_WORKER_TEXT}`];
    });

type Sessions = ReadonlyMap<Attempt["sessionId"], SessionRecord> | undefined;

/** Whether the graph's Lead is archived in `sessions` while it hasn't ended (ENG-1262). */
export const leaderlessIn = (graph: ConstellationRecord["graph"], sessions: Sessions) =>
  isLeaderless(graph, sessions?.get(graph.leadSessionId)?.session.state);

const leadLine = (graph: ConstellationRecord["graph"], sessions: Sessions) =>
  leaderlessIn(graph, sessions)
    ? `Lead: ${graph.leadSessionId} · archived, so this Constellation is leaderless; its Attempts carry on`
    : `Lead: ${graph.leadSessionId}`;

/** A stable, readable outline, computed only when requested. */
export const statusOutline = (
  record: ConstellationRecord,
  sessions?: ReadonlyMap<Attempt["sessionId"], SessionRecord>,
  host?: HostSlots,
  view: StatusView = {}
): string => {
  const { graph } = record;
  const scope = statusScope(record, view);
  const inScope = (attemptId: string) => scope === null || scopedAttempt(record, scope, attemptId);

  const lines = [
    `${inline(constellationName(record, view.workerText))} · ${graph.state} · revision ${graph.revision}`,
    leadLine(graph, sessions),
    ...navigatorDigestLine(record),
    ...leadDismissalLines(view.leadDismissed ?? [], "", leadNamesOf(view)),
  ];

  lines.push(...treeLines(record, scope, sessions, host, view));

  if (graph.tasks.length === 0) lines.push("No tasks yet.");

  lines.push(...questionLines(record, inScope, view.workerText));
  lines.push(...proposalLines(record, inScope, view.workerText));

  if (record.handoverRequest !== null)
    lines.push(
      `Handover queued · ${record.handoverRequest.requestId} · waiting for the Turn boundary`
    );

  for (const message of record.messages.values())
    lines.push(
      `Message ${message.id} · ${message.authority} · ${transitState(record, message.id)}:\n${shownBlock(sourcedText(view.workerText, record.operatorSources.get(message.id), message.text))}`
    );
  lines.push(...areaWarnings(record).map((warning) => `Area: ${warning}`));

  const ready = graph.tasks
    .filter((task) => !isParent(graph, task.id) && projectTask(record, task).state === "ready")
    .map((task) => task.id);

  lines.push(`Ready: ${ready.length > 0 ? ready.join(", ") : "none"}`);
  const slots = host === undefined ? null : slotLine(host, graph.id, view.workerText);

  if (slots !== null) lines.push(slots);
  lines.push(
    `Lead updates queued: ${graph.pendingNotifications.length}`,
    ...navigatorDigestLine(record)
  );

  if (
    graph.tasks.length > 0 &&
    graph.tasks.every((task) => task.canceled || projectTask(record, task).state === "done") &&
    !graph.attempts.some(activeAttempt)
  )
    lines.push("All tasks are done. The lead or user can complete the constellation.");

  return lines.join("\n");
};

const first = (text: string) => inline(firstLine(text));

const sentBackBy = (by: "user" | "lead" | "inspector" | null) =>
  Match.value(by).pipe(
    Match.when("user", () => " by the user"),
    Match.when("inspector", () => " by the inspector"),
    Match.orElse(() => "")
  );

/** One line per graph event, in the Lead's words; internal bookkeeping stays out. */
const eventLine = (
  record: ConstellationRecord,
  e: ConstellationEvent,
  allow: WorkerText | undefined,
  names?: LeadNames
): string | null => {
  const lead = () =>
    record.handovers.find((h) => h.revision > e.revision)?.from ?? record.graph.leadSessionId;

  const task = (id: string) => record.graph.attempts.find((a) => a.id === id)?.taskId ?? id;

  const from = (id: AttemptId | null, text: string) =>
    shown(
      workerText(
        allow,
        id === null ? undefined : attemptSource(record.graph.attempts, id),
        firstLine(text)
      )
    );

  return ConstellationEvent.match(e, {
    ConstellationStarted: () => "Constellation started.",
    ConstellationStateChanged: (x) => `Constellation ${x.state}.`,
    LeadHandoverRequested: (x) => `Handover requested by ${x.from}.`,
    LeadHandoverCancelled: (x) => `Handover cancelled: ${inline(x.reason)}.`,
    LeadChanged: (x) => `Lead changed to ${x.to}.`,
    LeadTargetChanged: (x) =>
      `Accepts now merge into ${inline(x.branch)}${x.leadCheckout === null ? "" : ` at ${inline(x.leadCheckout)}`}.${
        x.unmerged.length === 0
          ? ""
          : ` ${inline(x.branch)} lacks accepted ${x.unmerged.join(", ")}: merge their branches into it.`
      }`,
    TaskDeclared: (x) =>
      `${x.task.id} declared · ${shown(sourcedText(allow, x.by === "user" ? [] : [lead()], x.task.title))}.`,
    TaskEdited: (x) => `${x.task.id} edited · deps ${x.task.deps.join(", ") || "none"}.`,
    TaskCanceled: (x) => `${x.taskId} canceled.`,
    TaskProposed: (x) =>
      `${task(x.by)} proposed ${inline(x.task.id)} · ${shown(workerText(allow, attemptSource(record.graph.attempts, x.by), x.task.title))}.`,
    ProposalAccepted: (x) => `Proposal accepted: ${x.task.id}.`,
    ProposalDeclined: (x) => {
      const reason = first(x.reason);

      const visible =
        x.authorSessionId === null ||
        allowsWorkerText(allow, x.authorSessionId ?? lead(), reason !== "");

      return `Proposal declined: ${visible ? `${reason}.` : PRIVATE_WORKER_TEXT}`;
    },
    AttemptStarted: (x) =>
      `${x.attempt.taskId}: ${x.attempt.id} started on ${x.attempt.sessionId} (${x.attempt.cause._tag}).`,
    AttemptProgressed: (x) => `${task(x.attemptId)}: progress · ${from(x.attemptId, x.note)}.`,
    AttemptClaimed: (x) =>
      `${task(x.attemptId)}: claimed ${x.claim.head} · ${from(x.attemptId, x.claim.summary)}.`,
    ClaimApproved: (x) => `${task(x.attemptId)}: approved by the user.`,
    ClaimHandedUp: (x) => `${task(x.attemptId)}: handed up to the user.`,
    AttemptBlocked: (x) =>
      `${task(x.attemptId)}: blocked${x.on.length === 0 ? " awaiting the Lead" : ` by ${x.on.join(", ")}`} · ${from(x.attemptId, x.reason)}.`,
    AttemptUnblocked: (x) => `${task(x.attemptId)}: unblocked (${x.cause}).`,
    AttemptNudged: (x) => `${task(x.attemptId)}: nudged after a silent end.`,
    AttemptInterrupted: (x) => `${task(x.attemptId)}: Turn interrupted by a Daemon restart.`,
    AttemptStale: (x) => `${task(x.attemptId)}: Host offline.`,
    AttemptFresh: (x) => `${task(x.attemptId)}: Host back.`,
    AttemptAccepted: (x) =>
      `${task(x.attemptId)}: accepted at ${x.mergedHead} (${x.evidence}).${(x.findings ?? []).map((f) => ` ${inline(f.message)}: ${inline(f.fix)}.`).join("")}`,
    AttemptRejected: (x) =>
      `${task(x.attemptId)}: sent back${sentBackBy(x.by)} · ${sourcedText(allow, record.outcomeSources.get(x.attemptId), first(x.reason))}.`,
    InspectionStarted: (x) => `${task(x.attemptId)}: inspection started on ${x.head}.`,
    InspectionRecorded: (x) =>
      `${task(x.attemptId)}: inspector ${x.verdict === "approve" ? "approved" : "sent it back"} · ${shown(workerText(allow, record.inspectors.get(x.inspectionId), firstLine(x.reason)))}.`,
    InspectionEnded: (x) =>
      `${task(x.attemptId)}: inspection ended (${x.cause}) · ${shown(x.cause === "lost" ? workerText(allow, record.inspectors.get(x.inspectionId), x.reason) : x.reason)}.`,
    AttemptSettled: (x) =>
      `${task(x.attemptId)}: ${x.outcome}${x.failureKind === null ? "" : ` · ${failureKindLabel(x.failureKind)}`} · ${sourcedText(allow, record.outcomeSources.get(x.attemptId), first(x.reason))}.`,
    GatePromoted: (x) => `Gate ${x.taskId} is ready: every dependency accepted.`,
    NotificationQueued: () => null,
    LeadNotified: (x) =>
      `Digest ${x.steered ? "steered into your Turn" : "delivered"} · ${x.items.length} item(s)${x.audit === null ? "" : " · stall audit"}.`,
    OperatorMessageSent: (x) =>
      x.navigatorReask === true
        ? null
        : `Message ${x.id} to ${Match.value(x.target).pipe(
            Match.tag("Lead", () => "you"),
            Match.tag("Navigator", () => "the Navigator"),
            Match.tag("All", () => "all workers"),
            Match.tag("Worker", (t) => task(t.attemptId)),
            Match.exhaustive
          )} · ${shown(sourcedText(allow, record.operatorSources.get(x.id), firstLine(x.text)))}.`,
    WorkerInputDelivered: () => null,
    OperatorMessageHeld: () => null,
    OperatorMessageRouted: () => null,
    OperatorMessageResolved: (x) => x.reason ?? null,
    PeerMessage: (x) => `${task(x.from)} → ${task(x.to)}: ${from(x.from, x.text)}.`,
    LogbookNoted: (x) =>
      `${x.taskId}: note by ${x.author} · ${Match.value(x.author).pipe(
        Match.when("worker", () => from(x.attemptId, x.text)),
        Match.when("lead", () => workerText(allow, lead(), first(x.text))),
        Match.orElse(() => first(x.text))
      )}.`,
    NavigatorAttached: () => null,
    LeadProseChecked: () => null,
    NavigatorReleased: () => null,
    NavigatorWatched: (e) =>
      e.phase === "recovered"
        ? `Navigator delivery ${e.constellationId}:${e.preparedRevision} was unconfirmed at restart. Read Lead session history for its original Turns.`
        : null,
    QuestionEscalated: () => null,
    AttemptRecoveryContinued: (x) => `${task(x.attemptId)}: continued after a Daemon restart.`,
    LoopChecked: (x) =>
      loopEventLine(
        ConstellationEvent.cases.LoopChecked.make({
          ...x,
          reading: projectReading(allow, record.loopSources.get(x.taskId), x.reading),
        }),
        undefined,
        names
      ),
    LoopCheckStarted: () => null,
    LoopCheckSpawned: () => null,
    LoopCheckSettled: () => null,
    LoopRoundStarted: loopEventLine,
    LoopExited: (x) => loopEventLine(x, loopOf(record.graph, x.taskId), names),
    LoopStopped: loopEventLine,
    LoopCapRaised: loopEventLine,
    LoopTightened: loopEventLine,
    LoopRecheckRequested: loopEventLine,
    LoopEnded: loopEventLine,
    LoopHandedUp: loopEventLine,
  });
};

/** What changed after a graph revision, then where things stand; for a Lead that already knows the rest. */
export const statusSince = (
  record: ConstellationRecord,
  events: ReadonlyArray<EventEnvelope>,
  since: number,
  sessions?: ReadonlyMap<Attempt["sessionId"], SessionRecord>,
  host?: HostSlots,
  view: StatusView = {},
  provenance: ConstellationRecord = record
): string => {
  const { graph } = record;
  const scope = statusScope(record, view);

  const about = (id: TaskId | null) =>
    scope === null || view.task === undefined || (id !== null && scope.inScope(id));

  const changes = events.flatMap((envelope) => {
    const event = graphEvent(envelope.event);

    if (event === null || event.revision <= since || !about(eventTask(record, event))) return [];
    const text = eventLine(provenance, event, view.workerText, leadNamesOf(view));

    return text === null ? [] : [`${event.revision} · ${envelope.occurredAt} · ${text}`];
  });

  const ready = graph.tasks
    .filter(
      (task) =>
        about(task.id) && !isParent(graph, task.id) && projectTask(record, task).state === "ready"
    )
    .map((task) => task.id);

  // The same phase the Desktop App shows: stalled, idle, starting, waiting for a slot.
  const notWorking = graph.attempts.flatMap((a) => {
    const session = sessions?.get(a.sessionId);

    if (a.state !== "working" || session === undefined || !about(a.taskId)) return [];
    const phase = phaseOf(record, a, session, host);

    return phase.kind === "working"
      ? []
      : [
          `${a.taskId} (${phaseText(phase, host?.now ?? null, (text) => workerText(view.workerText, a.sessionId, text))})`,
        ];
  });

  return [
    `${inline(constellationName(record, view.workerText))} · ${graph.state} · revision ${graph.revision} · changes since revision ${since}: ${changes.length}`,
    ...(leaderlessIn(graph, sessions) ? [leadLine(graph, sessions)] : []),
    ...navigatorDigestLine(record),
    ...leadDismissalLines(view.leadDismissed ?? [], "", leadNamesOf(view)),
    ...(changes.length === 0 ? ["Nothing changed."] : changes),
    `In review: ${
      graph.attempts
        .filter((a) => a.state === "review" && about(a.taskId))
        .map((a) => (inspecting(a) ? `${a.taskId} (inspecting)` : a.taskId))
        .join(", ") || "none"
    }`,
    `Ready: ${ready.length > 0 ? ready.join(", ") : "none"}`,
    ...(notWorking.length === 0 ? [] : [`Not working: ${notWorking.join(", ")}`]),
    ...(host === undefined
      ? []
      : [slotLine(host, graph.id, view.workerText)].filter((line) => line !== null)),
    `Lead updates queued: ${graph.pendingNotifications.length}`,
  ].join("\n");
};
