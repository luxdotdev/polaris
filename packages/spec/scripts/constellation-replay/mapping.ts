import { checkedProse, promoteLateEnds } from "./leadTurns.ts";
import { OwedSignals } from "./signals.ts";
import type { ReplayContext, ReplayResourceEvent } from "./index.ts";
import { Match, Predicate } from "effect";
import type { Turn } from "../../../protocol/src/domain.ts";
import type { DomainEvent } from "../../../protocol/src/events.ts";
import type { TurnTrigger } from "../../../protocol/src/turnTrigger.ts";
import type { ConstellationEvent } from "../../../protocol/src/constellation/events.ts";
import {
  type ExitCondition,
  LEAD_QUESTION_ATTEMPT_ID,
} from "../../../protocol/src/constellation/domain.ts";
import { SEVERITY_RANK } from "../../../protocol/src/review.ts";
import {
  isLeadKickoffAction,
  isWatchNews,
} from "../../../../apps/daemon/src/constellation/delivery/watchContent.ts";

/** Quint strings have no escape syntax; encode arbitrary text injectively as UTF-16 hex. */
export const quintText = (text: string): string =>
  `"${text
    .split("")
    .map((unit) => unit.charCodeAt(0).toString(16).padStart(4, "0"))
    .join("")}"`;

export class ReplayIds {
  readonly values = new Map<string, number>();

  id(value: string): number {
    const existing = this.values.get(value);

    if (existing !== undefined) return existing;
    const id = this.values.size;
    this.values.set(value, id);

    return id;
  }

  set(): string {
    const ids = [...this.values.values()];

    return `Set(${(ids.length === 0 ? [0] : ids).join(", ")})`;
  }
}

interface LateLeadEnd {
  readonly endedAt: string;
  readonly sessionId: string;
  readonly inputs: ReadonlySet<string>;
}

export class ReplayGroup {
  readonly tasks = new ReplayIds();
  readonly sessions = new ReplayIds();
  readonly requests = new ReplayIds();
  readonly notifications = new ReplayIds();
  readonly heads = new ReplayIds();
  readonly interruptions = new ReplayIds();
  readonly handovers = new ReplayIds();
  readonly inputs = new ReplayIds();
  readonly outboxes = new ReplayIds();
  readonly attempts = new Map<string, number>();
  readonly inspections = new Map<string, number>();
  /** Each Loop's cap and kind as last sent to the spec, by Task. */
  readonly loops = new Map<string, string>();
  /** Each command run's number in its Loop, by run id; the spec numbers a Loop's runs from 0. */
  readonly runs = new Map<string, number>();
  readonly runCounts = new Map<string, number>();
  readonly workers = new Map<string, string>();
  readonly workerHosts = new Map<string, string>();
  readonly remoteTurns = new Set<string>();
  readonly blocks = new Map<string, { revision: number; on: Set<string> }>();
  readonly messages = new Map<
    string,
    { revision: number; attemptId: string | null; answer: boolean }
  >();
  readonly batches: Array<Array<string>> = [];
  readonly capacity = 1;
  /** Navigator (ADR 0124): Lead Turns that ended and questions by Attempt and id. */
  readonly turns = new ReplayIds();
  readonly watchPrompts = new ReplayIds();
  readonly questions = new Map<string, string>();
  readonly endedLeadTurns = new Set<string>();
  readonly navigatorInputs = new Set<string>();
  readonly inFlightLeadInputs = new Set<string>();
  readonly lateLeadEnds = new Map<string, LateLeadEnd>();
  readonly proseCandidates = new Map<
    string,
    { endedAt: string; ifReadable: "ceiling" | "rider" | null }
  >();
  readonly filedLeadQuestions = new Set<string>();
  kickoff: { turnId: string; ownAction: boolean } | null = null;
  readonly replyStarts = new Set<string>();
  readonly replyTurns = new Set<string>();
  newsRevision = 0;
  coveredNewsRevision = 0;
  watchPreparation: {
    revision: number;
    snapshotRevision: number;
    signals: ReadonlyArray<number>;
  } | null = null;
  readonly owedSignals = new OwedSignals();
  readonly recoveredSignals = new Set<number>();
  lead: string | null = null;
  navigator: string | null = null;
  navigatorTurn: string | null = null;
  lastWatch: { readonly id: number; readonly sessionId: string } | null = null;
  finalWatch: { readonly id: string; readonly sessionId: string } | null = null;
  isGraph = false;
  started = false;

  constructor(readonly owner: string) {}

  event(host: string, kind: string): string {
    return `{ host: ${quintText(host)}, kind: ${kind} }`;
  }

  attemptId(id: string): number {
    const index = this.attempts.get(id);

    if (index === undefined) throw new Error(`Attempt ${id} has no earlier AttemptStarted`);

    return index;
  }

  /** A run's number, or one no Loop ever gives a run: the spec then refuses what names it. */
  runNumber(id: string): number {
    return this.runs.get(id) ?? 1_000_000;
  }
  inspectionId(id: string): number {
    const index = this.inspections.get(id);

    if (index === undefined) throw new Error(`Inspection ${id} has no earlier InspectionStarted`);

    return index;
  }

  requestId(id: string): number {
    return this.requests.id(id);
  }

  outboxId(id: string): number {
    return this.outboxes.id(id);
  }

  /** The notification that queued a question, which is the model's id for it. */
  questionId(attemptId: string, questionId: string): number {
    const notification = this.questions.get(questionKey(attemptId, questionId));

    if (notification === undefined)
      throw new Error(`Question ${questionId} of Attempt ${attemptId} has no earlier notification`);

    return this.notifications.id(notification);
  }
}

const questionKey = (attemptId: string, questionId: string) =>
  JSON.stringify([attemptId, questionId]);

/**
 * A question keeps its addressee in the kind. One to the user is the Navigator's only when the
 * log routed it there (`routedTo`); one that fell back, or older than the field, is the user's.
 */
const notificationKind = (
  g: ReplayGroup,
  notification: import("../../../protocol/src/constellation/domain.ts").ConstellationNotification,
  rememberQuestion: boolean
) =>
  Match.value(notification.item).pipe(
    Match.tag("Settled", () => "settle"),
    Match.tag("Question", ({ attemptId, question, routedTo }) => {
      if (rememberQuestion) g.questions.set(questionKey(attemptId, question.id), notification.id);

      if (question.to !== "user") return "question";

      return routedTo === "navigator" ? "navigator_question" : "user_question";
    }),
    Match.tag("Loop", () => "loop"),
    Match.orElse(() => "message")
  );

/** An answer is a message that names its question; `by` is null on logs older than the field. */
const answered = (
  g: ReplayGroup,
  message: Extract<ConstellationEvent, { _tag: "OperatorMessageSent" }>
): Array<string> => {
  if (message.questionId == null) return [];

  const source = Predicate.isTagged(message.target, "Worker")
    ? message.target.attemptId
    : Predicate.isTagged(message.target, "Lead")
      ? LEAD_QUESTION_ATTEMPT_ID
      : null;

  return source === null
    ? []
    : [
        `QuestionAnswered({ id: ${g.questionId(source, message.questionId)}, by: ${JSON.stringify(message.by ?? "user")} })`,
      ];
};

const watchEndState = (turn: Turn) => {
  if (turn.finalWatchInterrupted === true)
    return turn.status === "interrupted" && turn.interruptRequestedAt == null
      ? "interrupted"
      : "invalid";

  return turn.status === "interrupted" ? "stopped" : turn.status;
};

export const mapWatchTurn = (
  g: ReplayGroup,
  turn: Turn,
  trigger: typeof TurnTrigger.cases.WatchTurn.Type,
  host: string,
  started: boolean,
  commanded: boolean
) => {
  if (host !== g.owner) throw new Error("A Watch Turn was not committed by its owner");
  const final = trigger.final === true;
  const key = `{ id: ${g.turns.id(turn.id)}, navigator: ${g.sessions.id(turn.sessionId)}, final: ${final}, turns: ${watchTurns(g, trigger.leadTurnIds)}, since: ${trigger.sinceRevision}, prompt: ${g.watchPrompts.id(turn.prompt)} }`;

  if (started) {
    g.lastWatch = { id: g.turns.id(turn.id), sessionId: turn.sessionId };

    if (final) g.finalWatch = { id: turn.id, sessionId: turn.sessionId };

    const clean =
      turn.status === "working" &&
      turn.endedAt === null &&
      turn.finalWatchInterrupted !== true &&
      turn.interruptRequestedAt == null &&
      turn.interruptUnconfirmedAt == null;

    return g.event(
      host,
      `WatchTurnStarted({ key: ${key}, commanded: ${commanded}, clean: ${clean} })`
    );
  }

  return g.event(
    host,
    `WatchTurnEnded({ key: ${key}, state: ${JSON.stringify(watchEndState(turn))} })`
  );
};

export const mapFinalWatchNotify = (
  g: ReplayGroup,
  event: Extract<DomainEvent, { _tag: "SessionNotified" }>,
  host: string
) => {
  const watch = g.finalWatch;

  if (
    watch?.sessionId !== event.sessionId ||
    event.notification.id !== `navigator-final-notify:${watch.id}`
  )
    return null;

  if (host !== g.owner)
    throw new Error("A final Watch Turn's notify was not committed by its owner");

  return g.event(host, `FinalWatchNotified(${g.turns.id(watch.id)})`);
};

type WatchedEvent = Extract<ConstellationEvent, { _tag: "NavigatorWatched" }>;

const watchClock = (event: WatchedEvent) => (event.at === undefined ? -1 : Date.parse(event.at));

const watchTurns = (g: ReplayGroup, ids: ReadonlyArray<string>) =>
  `Set(${ids.map((id) => g.turns.id(id)).join(", ")})`;

const steerKey = (g: ReplayGroup, e: WatchedEvent, id: number) =>
  `{ id: ${id}, navigator: ${g.sessions.id(e.navigatorSessionId)}, turn: ${g.turns.id(e.turnId)}, turns: ${watchTurns(g, e.leadTurnIds)} }`;

const preparedSteer = (g: ReplayGroup, e: WatchedEvent) => {
  const { prefix } = e;

  if (prefix === undefined) throw new Error("A prepared Navigator steer requires a prefix");

  const ends = prefix.turnEnds.map(
    ({ turnId, endedAt }) => `${g.turns.id(turnId)} -> ${Date.parse(endedAt)}`
  );

  const questions = prefix.questionKeys.map((key) =>
    g.notifications.id(g.questions.get(key) ?? key)
  );

  const signals = new Set(prefix.signalRevisions);

  const proof =
    g.navigatorTurn === e.turnId &&
    prefix.snapshotRevision === e.revision - 1 &&
    g.owedSignals.owes(prefix.signalRevisions) &&
    [...signals].every((rev) => rev <= prefix.snapshotRevision) &&
    new Set(prefix.turnEnds.map(({ turnId }) => turnId)).size === ends.length;

  return `WatchSteerPrepared({ key: ${steerKey(g, e, e.revision)}, ends: Map(${ends.join(", ")}), questions: Set(${questions.join(", ")}), signals: ${signals.size}, at: ${watchClock(e)}, proof: ${proof}, more: ${e.more === true} })`;
};

const watchPageReceipt = (g: ReplayGroup, e: WatchedEvent) => {
  const { prefix } = e;

  if (prefix === undefined) {
    g.recoveredSignals.clear();
    g.owedSignals.cover();

    return "{ signals: -1, questions: Set(), recoveredSignals: 0, more: false }";
  }

  const selected = new Set(prefix.signalRevisions);

  if (
    selected.size !== prefix.signalRevisions.length ||
    [...selected].some((id) => id > prefix.snapshotRevision)
  )
    throw new Error("Invalid Watch signal coverage");

  // A count no View ever holds: the spec then refuses a page naming a signal that is not owed.
  const covered = g.owedSignals.owes(prefix.signalRevisions) ? selected.size : 1_000_000;
  g.owedSignals.cover(prefix.signalRevisions);

  const recoveredSignals = [...selected].filter((revision) =>
    g.recoveredSignals.delete(revision)
  ).length;

  const questions = prefix.questionKeys.map((key) =>
    g.notifications.id(g.questions.get(key) ?? key)
  );

  return `{ signals: ${covered}, questions: Set(${questions.join(", ")}), recoveredSignals: ${recoveredSignals}, more: ${e.more === true} }`;
};

const settledWatchSteer = (g: ReplayGroup, e: WatchedEvent) => {
  const prepared = g.watchPreparation;

  if (prepared !== null && prepared.revision === e.preparedRevision) {
    if (e.phase !== "refused") g.coveredNewsRevision = prepared.snapshotRevision;

    if (e.phase === "recovered")
      for (const revision of prepared.signals) g.recoveredSignals.add(revision);

    if (e.phase === undefined) g.owedSignals.cover(prepared.signals);
    g.watchPreparation = null;
  }

  return `WatchSteerSettled({ key: ${steerKey(g, e, e.preparedRevision ?? -1)}, outcome: ${JSON.stringify(e.phase ?? "accepted")} })`;
};

/** A Harness question answered or withdrawn while its signal is owed (ENG-1375). */
export const mapSettledQuestion = (
  g: ReplayGroup,
  requestId: string,
  host: string
): Array<string> => {
  const revision = g.owedSignals.withdraw(requestId);

  if (revision === null) return [];
  const steer = g.watchPreparation;
  const prepared = steer?.signals.includes(revision) === true;

  if (steer !== null)
    g.watchPreparation = { ...steer, signals: steer.signals.filter((owed) => owed !== revision) };

  const retried = g.recoveredSignals.delete(revision);

  return [
    g.event(host, `NavigatorSignalWithdrawn({ prepared: ${prepared}, retried: ${retried} })`),
  ];
};

const watched = (g: ReplayGroup, e: WatchedEvent) => {
  if (e.steered && e.phase === "prepared") {
    if (e.prefix !== undefined)
      g.watchPreparation = {
        revision: e.revision,
        snapshotRevision: e.prefix.snapshotRevision,
        signals: e.prefix.signalRevisions,
      };

    return preparedSteer(g, e);
  }

  if (e.steered && (e.phase !== undefined || e.preparedRevision !== undefined))
    return settledWatchSteer(g, e);

  g.coveredNewsRevision = e.revision;

  return `NavigatorWatched({ navigator: ${g.sessions.id(e.navigatorSessionId)}, turns: ${watchTurns(g, e.leadTurnIds)}, steered: ${e.steered}, watch: ${e.steered ? -1 : g.turns.id(e.turnId)}, at: ${watchClock(e)}, retry: ${e.preparedRevision ?? -1}, page: ${watchPageReceipt(g, e)} })`;
};

const unblockTurn = (
  g: ReplayGroup,
  attemptId: string,
  companions: ReadonlyArray<import("../../../protocol/src/events.ts").DomainEvent>
) => {
  const sessionId = g.workers.get(attemptId);

  if (g.workerHosts.get(attemptId) === g.owner)
    return companions.some(
      (e) => Predicate.isTagged(e, "TurnStarted") && e.turn.sessionId === sessionId
    );

  return companions.some(
    (e) =>
      Predicate.isTagged(e, "WorkerInputDelivered") &&
      e.sessionId === sessionId &&
      g.remoteTurns.has(JSON.stringify([e.id, sessionId]))
  );
};

const unblockFresh = (
  g: ReplayGroup,
  attemptId: string,
  companions: ReadonlyArray<DomainEvent>,
  queuedInputId?: string
) => {
  const block = g.blocks.get(attemptId);

  if (block === undefined) return false;

  const provesUnblock = (id: string) => {
    const message = g.messages.get(id);

    return (
      message?.attemptId === attemptId &&
      (message.revision > block.revision || (message.answer && block.on.size === 0))
    );
  };

  if (queuedInputId !== undefined)
    return g.workerHosts.get(attemptId) === g.owner && provesUnblock(queuedInputId);

  return companions.some(
    (e) =>
      Predicate.isTagged(e, "WorkerInputDelivered") &&
      e.sessionId === g.workers.get(attemptId) &&
      provesUnblock(e.id)
  );
};

const taskDeclaration = (
  g: ReplayGroup,
  task: {
    readonly id: string;
    readonly deps: ReadonlyArray<string>;
    readonly kind: "task" | "gate";
    readonly parent: string | null;
  }
) =>
  `TaskDeclared({ task: ${g.tasks.id(task.id)}, deps: Set(${task.deps.map((id) => g.tasks.id(id)).join(", ")}), parent: ${task.parent === null ? -1 : g.tasks.id(task.parent)}, gate: ${task.kind === "gate"} })`;

interface LoopTask {
  readonly id: string;
  readonly loop?: { readonly cap: number; readonly until: ExitCondition } | null | undefined;
  readonly round?: number | null | undefined;
}

/** A reading's or a run's basis as the spec's fields: the Round's Attempts and the checkout head. */
const basisOf = (
  g: ReplayGroup,
  basis: { readonly attempts: ReadonlyArray<string>; readonly head: string | null }
) =>
  `basis: Set(${basis.attempts.map((id) => g.attemptId(id)).join(", ")}), tip: ${basis.head === null ? -1 : g.heads.id(basis.head)}`;

/** A count condition as the spec's `Bar`; the other kinds have none, so theirs is never read. */
const barOf = (until: ExitCondition) =>
  Predicate.isTagged(until, "Count")
    ? `{ severity: ${SEVERITY_RANK[until.of.severity]}, atMost: ${until.atMost} }`
    : "{ severity: 0, atMost: 0 }";

/** The spec's `LoopDeclared` or `LoopDropped` when a Task's Loop changed, else nothing. */
const loopDeclaration = (g: ReplayGroup, task: LoopTask): Array<string> => {
  const id = g.tasks.id(task.id);

  if (task.loop == null) return g.loops.delete(task.id) ? [`LoopDropped(${id})`] : [];
  const auto = Predicate.isTagged(task.loop.until, "Checks");
  const command = Predicate.isTagged(task.loop.until, "Command");
  const bar = barOf(task.loop.until);
  const declared = `${task.loop.cap}|${auto}:${command}|${bar}`;

  if (g.loops.get(task.id) === declared) return [];
  g.loops.set(task.id, declared);

  return [
    `LoopDeclared({ task: ${id}, cap: ${task.loop.cap}, auto: ${auto}, command: ${command}, bar: ${bar} })`,
  ];
};

/** A Task as the spec declares it: the Task, its Loop, and the Round a fix Task belongs to. */
const declared = (g: ReplayGroup, task: Parameters<typeof taskDeclaration>[1] & LoopTask) => [
  taskDeclaration(g, task),
  ...loopDeclaration(g, task),
  ...(task.round == null
    ? []
    : [`FixMapped({ task: ${g.tasks.id(task.id)}, round: ${task.round} })`]),
];

const loopOf = (g: ReplayGroup, e: { readonly taskId: string; readonly round: number }) =>
  `{ task: ${g.tasks.id(e.taskId)}, round: ${e.round} }`;

export const mapGraphEvent = (
  g: ReplayGroup,
  event: ConstellationEvent,
  host: string,
  context?: ReplayContext,
  companions: ReadonlyArray<import("../../../protocol/src/events.ts").DomainEvent> = []
): Array<string> => {
  if (host !== g.owner) throw new Error("Constellation event was not committed by its owner");

  if (
    !g.started &&
    !Match.value(event).pipe(
      Match.tag("ConstellationStarted", () => true),
      Match.orElse(() => false)
    )
  )
    throw new Error("replay requires an earlier ConstellationStarted");
  g.isGraph = true;

  g.owedSignals.observe(event, g.navigator !== null);

  if (isWatchNews(event)) g.newsRevision = event.revision;

  if (g.kickoff !== null && isLeadKickoffAction(event)) g.kickoff.ownAction = true;
  const records = (kinds: ReadonlyArray<string>) => kinds.map((kind) => g.event(host, kind));
  const record = (kind: string) => records([kind]);

  return Match.value(event).pipe(
    Match.tagsExhaustive({
      ConstellationStarted: ({ constellation }) => {
        if (g.started) throw new Error("ConstellationStarted repeated");
        g.started = true;

        if (
          constellation.tasks.length > 0 ||
          constellation.attempts.length > 0 ||
          constellation.state !== "planning"
        ) {
          throw new Error(
            "replay requires the complete log from an empty planning Constellation, not a snapshot"
          );
        }

        if (constellation.hostId !== g.owner || host !== g.owner)
          throw new Error("ConstellationStarted was not committed by the owner");
        g.sessions.id(constellation.leadSessionId);
        g.lead = constellation.leadSessionId;

        return [];
      },
      ConstellationStateChanged: ({ state }) =>
        record(`ConstellationStateChanged(${JSON.stringify(state)})`),
      LeadHandoverRequested: ({ requestId, from }) =>
        record(
          `LeadHandoverRequested({ id: ${g.handovers.id(requestId)}, from: ${g.sessions.id(from)} })`
        ),
      LeadHandoverCancelled: ({ requestId }) =>
        record(`LeadHandoverCancelled(${g.handovers.id(requestId)})`),
      LeadChanged: ({ to, requestId }) => {
        g.lead = to;

        return record(
          `LeadChanged({ to: ${g.sessions.id(to)}, request: ${requestId === null ? -1 : g.handovers.id(requestId)} })`
        );
      },
      // The spec leaves git out of Accept, so where it merges is not modelled (ADR 0099).
      LeadTargetChanged: () => [],
      AttemptInterrupted: ({ attemptId, interruptionId, eligible }) =>
        record(
          `AttemptInterrupted({ attempt: ${g.attemptId(attemptId)}, interruption: ${g.interruptions.id(interruptionId)}, eligible: ${eligible} })`
        ),
      AttemptStale: ({ attemptId }) => record(`AttemptStale(${g.attemptId(attemptId)})`),
      AttemptFresh: ({ attemptId }) => record(`AttemptFresh(${g.attemptId(attemptId)})`),
      WorkerInputDelivered: (input) => {
        const { id, sessionId, at, turnId } = input;
        const delivered = `WorkerInputDelivered({ id: ${g.inputs.id(id)}, session: ${g.sessions.id(sessionId)} })`;

        if (g.navigator === null || g.lead !== sessionId || !g.navigatorInputs.has(id))
          return record(delivered);
        g.inFlightLeadInputs.delete(id);
        const promoted = promoteLateEnds(g, input);

        if (turnId !== undefined) {
          g.replyTurns.add(JSON.stringify([sessionId, turnId]));

          return records([delivered, `LeadReplyInput(${g.turns.id(turnId)})`, ...promoted]);
        }

        g.replyStarts.add(JSON.stringify([sessionId, at]));

        return records([delivered, ...promoted]);
      },
      TaskDeclared: ({ task }) => records(declared(g, task)),
      TaskEdited: ({ task }) =>
        records([
          `TaskEdited({ task: ${g.tasks.id(task.id)}, deps: Set(${task.deps.map((id) => g.tasks.id(id)).join(", ")}), parent: ${task.parent === null ? -1 : g.tasks.id(task.parent)}, gate: ${task.kind === "gate"} })`,
          ...loopDeclaration(g, task),
        ]),
      TaskCanceled: ({ taskId }) => {
        for (const block of g.blocks.values()) block.on.delete(taskId);

        return record(`TaskCanceled(${g.tasks.id(taskId)})`);
      },
      ProposalAccepted: ({ task }) => records(declared(g, task)),
      TaskProposed: () => [],
      ProposalDeclined: () => [],
      AttemptStarted: ({ attempt }) => {
        if (g.attempts.has(attempt.id)) throw new Error(`AttemptStarted repeated ${attempt.id}`);
        const index = g.attempts.size;
        g.attempts.set(attempt.id, index);
        g.workers.set(attempt.id, attempt.sessionId);
        g.workerHosts.set(attempt.id, attempt.hostId);

        const ref = Match.value(attempt.cause).pipe(
          Match.tag("Initial", () => -1),
          Match.orElse((cause) => g.attemptId(cause.ref))
        );

        // The spec derives the Round; the runtime's own stamp rides along to be compared.
        return records([
          `AttemptStarted({ task: ${g.tasks.id(attempt.taskId)}, session: ${g.sessions.id(attempt.sessionId)}, ref: ${ref}, mergeBase: ${quintText(
            Match.value(attempt.cause).pipe(
              Match.tag("MergeConflict", (cause) => cause.base),
              Match.orElse(() => "")
            )
          )} })`,
          `RoundStamped({ attempt: ${index}, round: ${attempt.round ?? 0} })`,
        ]);
      },
      AttemptProgressed: ({ attemptId }) => record(`AttemptProgressed(${g.attemptId(attemptId)})`),
      AttemptClaimed: ({ attemptId, claim }) =>
        record(
          `AttemptClaimed({ attempt: ${g.attemptId(attemptId)}, sha: ${g.heads.id(claim.head)}, disposed: ${claim.decisions.some((decision) => decision.includes(claim.head))} })`
        ),
      ClaimApproved: ({ attemptId }) => record(`ClaimApproved(${g.attemptId(attemptId)})`),
      ClaimHandedUp: ({ attemptId }) => record(`ClaimHandedUp(${g.attemptId(attemptId)})`),
      AttemptBlocked: ({ attemptId, on, revision }) => {
        g.blocks.set(attemptId, { revision, on: new Set(on) });

        return record(
          `AttemptBlocked({ attempt: ${g.attemptId(attemptId)}, on: Set(${on.map((id) => g.tasks.id(id)).join(", ")}) })`
        );
      },
      AttemptUnblocked: ({ attemptId, cause, queuedInputId }) =>
        record(
          `AttemptUnblocked({ attempt: ${g.attemptId(attemptId)}, cause: ${JSON.stringify(cause)}, turn: ${unblockTurn(g, attemptId, companions)}, fresh: ${cause === "Accepted" || unblockFresh(g, attemptId, companions, queuedInputId)} })`
        ),
      AttemptNudged: ({ attemptId }) => record(`AttemptNudged(${g.attemptId(attemptId)})`),
      AttemptAccepted: ({ attemptId, mergedHead }) =>
        record(
          `AttemptAccepted({ attempt: ${g.attemptId(attemptId)}, sha: ${g.heads.id(mergedHead)} })`
        ),
      AttemptRejected: ({ attemptId, reason }) =>
        record(
          `AttemptRejected({ attempt: ${g.attemptId(attemptId)}, reason: ${quintText(reason)} })`
        ),
      AttemptSettled: ({ attemptId, outcome, failureKind }) => {
        if (context === undefined)
          throw new Error(
            "AttemptSettled requires batch.context (offlineSessionIds and commanded)"
          );
        const worker = g.workers.get(attemptId);
        const stale = worker !== undefined && context.offlineSessionIds.includes(worker);

        return record(
          `AttemptSettled({ attempt: ${g.attemptId(attemptId)}, outcome: ${JSON.stringify(outcome)}, stale: ${stale}, commanded: ${context.commanded}, kind: ${JSON.stringify(failureKind ?? "")} })`
        );
      },
      GatePromoted: ({ taskId }) => record(`GatePromoted(${g.tasks.id(taskId)})`),
      NotificationQueued: ({ notification, replayedQuestion }) => {
        const leadTurnId = Predicate.isTagged(notification.item, "Question")
          ? notification.item.leadTurnId
          : null;

        const kinds = [
          `NotificationQueued({ id: ${g.notifications.id(notification.id)}, kind: ${JSON.stringify(notificationKind(g, notification, replayedQuestion !== true))} })`,
        ];

        if (leadTurnId != null) {
          g.filedLeadQuestions.add(leadTurnId);

          if (g.proseCandidates.delete(leadTurnId))
            kinds.push(`LeadProseChecked(${g.turns.id(leadTurnId)})`);
        }

        return records(kinds);
      },
      LeadNotified: ({ items, leadSessionId, steered, audit }) => {
        if (new Set(items).size !== items.length)
          throw new Error("LeadNotified repeats a notification ID");

        return record(
          `LeadNotified({ ids: Set(${items.map((id) => g.notifications.id(id)).join(", ")}), lead: ${g.sessions.id(leadSessionId)}, steered: ${steered}, audit: Set(${(audit?.gates ?? []).map((id) => g.tasks.id(id)).join(", ")}), slots: Set(${(audit?.slots ?? []).map((id) => g.attemptId(id)).join(", ")}) })`
        );
      },
      AttemptRecoveryContinued: ({ attemptId, interruptionId }) =>
        record(
          `AttemptRecoveryContinued({ attempt: ${g.attemptId(attemptId)}, interruption: ${g.interruptions.id(interruptionId)} })`
        ),
      OperatorMessageSent: (message) => {
        if (message.by === "navigator") {
          g.navigatorInputs.add(message.id);

          if (g.navigator !== null && Predicate.isTagged(message.target, "Lead"))
            g.inFlightLeadInputs.add(message.id);
        }

        if (Predicate.isTagged(message.target, "Navigator")) {
          if (message.detectedQuestion !== undefined) {
            g.proseCandidates.delete(message.detectedQuestion.turnId);

            return record(`NavigatorProseQuestion(${g.turns.id(message.detectedQuestion.turnId)})`);
          }

          if (message.navigatorReask === true) {
            if (message.by != null)
              throw new Error("A Navigator re-ask note comes from the Daemon");

            return record("NavigatorMessaged");
          }

          if (message.by !== "lead") throw new Error("Only the Lead sends a Navigator message");

          return record("NavigatorMessaged");
        }

        g.messages.set(message.id, {
          revision: message.revision,
          attemptId: Predicate.isTagged(message.target, "Worker") ? message.target.attemptId : null,
          answer: message.questionId !== null,
        });

        return answered(g, message).map((kind) => g.event(host, kind));
      },
      OperatorMessageHeld: ({ id, hold }) =>
        record(
          `MessageHeld({ id: ${g.inputs.id(id)}, task: ${g.tasks.id(hold.taskId)}, after: ${g.attemptId(hold.after)} })`
        ),
      OperatorMessageRouted: ({ id, sessionId, route }) =>
        record(
          `MessageRouted({ id: ${g.inputs.id(id)}, session: ${g.sessions.id(sessionId)}, attempt: ${g.attemptId(route.attemptId)} })`
        ),
      OperatorMessageResolved: ({ id }) => {
        g.messages.delete(id);

        return [];
      },
      PeerMessage: () => [],
      NavigatorAttached: ({ sessionId, revision, kickoffTurnId }) => {
        g.navigator = sessionId;
        g.kickoff =
          kickoffTurnId === undefined ? null : { turnId: kickoffTurnId, ownAction: false };
        g.coveredNewsRevision = revision;

        return record(`NavigatorAttached(${g.sessions.id(sessionId)})`);
      },
      NavigatorReleased: ({ sessionId, reason, finalWatch }) => {
        g.navigator = null;
        g.proseCandidates.clear();

        return record(
          `NavigatorReleased({ session: ${g.sessions.id(sessionId)}, reason: ${JSON.stringify(reason)}, finalWatch: ${finalWatch === true} })`
        );
      },
      NavigatorWatched: (e) => record(watched(g, e)),
      LeadProseChecked: ({ ends }) => records(checkedProse(g, ends)),
      QuestionEscalated: ({ attemptId, questionId }) =>
        record(`QuestionEscalated(${g.questionId(attemptId, questionId)})`),
      InspectionStarted: ({ attemptId, inspectionId, head, accept }) => {
        if (g.inspections.has(inspectionId))
          throw new Error(`InspectionStarted repeated ${inspectionId}`);
        g.inspections.set(inspectionId, g.inspections.size);

        return record(
          `InspectionStarted({ attempt: ${g.attemptId(attemptId)}, sha: ${g.heads.id(head)}, accept: ${accept} })`
        );
      },
      InspectionRecorded: ({ inspectionId, route }) =>
        record(
          `InspectionRecorded({ inspection: ${g.inspectionId(inspectionId)}, route: ${JSON.stringify(route)} })`
        ),
      InspectionEnded: ({ inspectionId, cause }) =>
        record(
          `InspectionEnded({ inspection: ${g.inspectionId(inspectionId)}, cause: ${JSON.stringify(cause)} })`
        ),
      LoopChecked: (e) => {
        const ran = Match.value(e.reading).pipe(
          Match.tag("Command", (reading) => reading.exitCode !== null),
          Match.tag("Count", (reading) => reading.count !== null),
          Match.orElse(() => true)
        );

        return record(
          `LoopChecked({ task: ${g.tasks.id(e.taskId)}, round: ${e.round}, met: ${e.met}, ran: ${ran}, runId: ${e.runId === null ? -1 : g.runNumber(e.runId)}, ${basisOf(g, e.basis)} })`
        );
      },
      LoopCheckStarted: (e) => {
        const count = g.runCounts.get(e.taskId) ?? 0;

        if (g.runs.has(e.run.id)) throw new Error(`LoopCheckStarted repeated ${e.run.id}`);
        g.runs.set(e.run.id, count);
        g.runCounts.set(e.taskId, count + 1);

        return record(
          `LoopCheckStarted({ task: ${g.tasks.id(e.taskId)}, round: ${e.round}, runId: ${count}, ${basisOf(g, e.run.basis)}, replaces: ${e.replaces === null ? -1 : g.runNumber(e.replaces)} })`
        );
      },
      LoopCheckSpawned: (e) =>
        record(
          `LoopCheckSpawned({ ${loopOf(g, e).slice(2, -2)}, runId: ${g.runNumber(e.runId)} })`
        ),
      LoopCheckSettled: (e) =>
        record(
          `LoopCheckSettled({ ${loopOf(g, e).slice(2, -2)}, runId: ${g.runNumber(e.runId)}, outcome: ${JSON.stringify(e.outcome)} })`
        ),
      LoopRoundStarted: (e) => record(`LoopRoundStarted(${loopOf(g, e)})`),
      LoopExited: (e) => record(`LoopExited(${loopOf(g, e)})`),
      LoopStopped: (e) =>
        record(
          `LoopStopped({ task: ${g.tasks.id(e.taskId)}, round: ${e.round}, cause: ${JSON.stringify(e.cause)} })`
        ),
      LoopCapRaised: ({ taskId, cap }) => {
        // The fold rewrites the Task's cap, so a later edit carries it: it is not a new declaration.
        const [, ...kept] = (g.loops.get(taskId) ?? "").split("|");
        g.loops.set(taskId, [cap, ...kept].join("|"));

        return record(`LoopCapRaised({ task: ${g.tasks.id(taskId)}, cap: ${cap} })`);
      },
      LoopTightened: (e) => {
        const [cap, kind] = (g.loops.get(e.taskId) ?? "").split("|");
        const bar = barOf(e.until);
        g.loops.set(e.taskId, [cap, kind, bar].join("|"));

        return record(
          `LoopTightened({ task: ${g.tasks.id(e.taskId)}, round: ${e.round}, bar: ${bar} })`
        );
      },
      LoopRecheckRequested: (e) => record(`LoopRecheckRequested(${loopOf(g, e)})`),
      LoopEnded: (e) => record(`LoopEnded(${loopOf(g, e)})`),
      LoopHandedUp: (e) => record(`LoopHandedUp(${loopOf(g, e)})`),
      LogbookNoted: ({ taskId, attemptId, author }) =>
        record(
          `LogbookNoted({ task: ${g.tasks.id(taskId)}, attempt: ${attemptId === null ? -1 : g.attemptId(attemptId)}, author: ${JSON.stringify(author)} })`
        ),
    })
  );
};

export const resourceKey = (
  event: ReplayResourceEvent
): { readonly host: string; readonly name: string } =>
  Match.value(event).pipe(
    Match.tag("ResourceDeclared", ({ resource }) => ({
      host: resource.hostId,
      name: resource.name,
    })),
    Match.tag("ResourceLeased", ({ lease }) => ({ host: lease.hostId, name: lease.resource })),
    Match.orElse((resource) => ({ host: resource.hostId, name: resource.resource }))
  );

export const mapResourceEvent = (
  g: ReplayGroup,
  event: ReplayResourceEvent,
  host: string
): Array<string> => {
  const record = (kind: string) => [g.event(host, kind)];

  return Match.value(event).pipe(
    Match.tagsExhaustive({
      ResourceDeclared: ({ resource }) => {
        return record(`ResourceDeclared(${resource.capacity})`);
      },
      ResourceLeaseQueued: ({ requestId }) =>
        record(`ResourceLeaseQueued(${g.requestId(requestId)})`),
      ResourceLeased: ({ lease }) => record(`ResourceLeased(${g.requestId(lease.id)})`),
      ResourceReleased: ({ leaseId }) => record(`ResourceReleased(${g.requestId(leaseId)})`),
    })
  );
};

/** First-Turn facts belong to the worker Host; owner graph events remain owner-only. */
export const mapFirstTurn = (g: ReplayGroup, turn: Turn, host: string): Array<string> => {
  const attempt = [...g.attempts.keys()].find((id) => turn.id === `${id}:start`);

  if (attempt === undefined) return [];

  if (g.workers.get(attempt) !== turn.sessionId || g.workerHosts.get(attempt) !== host)
    throw new Error("First Turn was not committed by its worker Host and Session");

  return [g.event(host, `FirstTurnStarted(${g.attemptId(attempt)})`)];
};
