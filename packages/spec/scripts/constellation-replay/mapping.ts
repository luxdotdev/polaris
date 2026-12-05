import type { ReplayContext, ReplayResourceEvent } from "./index.ts";
import { Match, Predicate } from "effect";
import type { Turn } from "../../../protocol/src/domain.ts";
import type { ConstellationEvent } from "../../../protocol/src/constellation/events.ts";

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
  readonly workers = new Map<string, string>();
  readonly workerHosts = new Map<string, string>();
  readonly remoteTurns = new Set<string>();
  readonly blockRevisions = new Map<string, number>();
  readonly messages = new Map<string, { revision: number; attemptId: string | null }>();
  readonly batches: Array<Array<string>> = [];
  readonly capacity = 1;
  /** Navigator (ADR 0122): Lead Turns that ended, questions by Attempt and id, Watch Turns begun. */
  readonly turns = new ReplayIds();
  readonly questions = new Map<string, string>();
  readonly watchTurns = new Set<string>();
  lead: string | null = null;
  navigator: string | null = null;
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

export const watchTurnKey = (turnId: string, sessionId: string) =>
  JSON.stringify([turnId, sessionId]);

/**
 * A question keeps its addressee in the kind. One to the user is the Navigator's only when the
 * log routed it there (`routedTo`); one that fell back, or older than the field, is the user's.
 */
const notificationKind = (
  g: ReplayGroup,
  notification: import("../../../protocol/src/constellation/domain.ts").ConstellationNotification
) =>
  Match.value(notification.item).pipe(
    Match.tag("Settled", () => "settle"),
    Match.tag("Question", ({ attemptId, question, routedTo }) => {
      g.questions.set(questionKey(attemptId, question.id), notification.id);

      if (question.to !== "user") return "question";

      return routedTo === "navigator" ? "navigator_question" : "user_question";
    }),
    Match.orElse(() => "message")
  );

/** An answer is a message that names its question; `by` is null on logs older than the field. */
const answered = (
  g: ReplayGroup,
  message: Extract<ConstellationEvent, { _tag: "OperatorMessageSent" }>
): Array<string> => {
  if (message.questionId == null || !Predicate.isTagged(message.target, "Worker")) return [];

  return [
    `QuestionAnswered({ id: ${g.questionId(message.target.attemptId, message.questionId)}, by: ${JSON.stringify(message.by ?? "user")} })`,
  ];
};

/** `turn`: the Watch Turn began on the Navigator, or the watch was steered into its live Turn. */
const watched = (g: ReplayGroup, e: Extract<ConstellationEvent, { _tag: "NavigatorWatched" }>) =>
  `NavigatorWatched({ navigator: ${g.sessions.id(e.navigatorSessionId)}, turns: Set(${e.leadTurnIds.map((id) => g.turns.id(id)).join(", ")}), steered: ${e.steered}, turn: ${e.steered || g.watchTurns.has(watchTurnKey(e.turnId, e.navigatorSessionId))} })`;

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
  companions: ReadonlyArray<import("../../../protocol/src/events.ts").DomainEvent>
) =>
  companions.some(
    (e) =>
      Predicate.isTagged(e, "WorkerInputDelivered") &&
      e.sessionId === g.workers.get(attemptId) &&
      g.messages.get(e.id)?.attemptId === attemptId &&
      (g.messages.get(e.id)?.revision ?? -1) > (g.blockRevisions.get(attemptId) ?? Infinity)
  );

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
  const record = (kind: string) => [g.event(host, kind)];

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
      AttemptInterrupted: ({ attemptId, interruptionId, eligible }) =>
        record(
          `AttemptInterrupted({ attempt: ${g.attemptId(attemptId)}, interruption: ${g.interruptions.id(interruptionId)}, eligible: ${eligible} })`
        ),
      AttemptStale: ({ attemptId }) => record(`AttemptStale(${g.attemptId(attemptId)})`),
      AttemptFresh: ({ attemptId }) => record(`AttemptFresh(${g.attemptId(attemptId)})`),
      WorkerInputDelivered: ({ id, sessionId }) =>
        record(
          `WorkerInputDelivered({ id: ${g.inputs.id(id)}, session: ${g.sessions.id(sessionId)} })`
        ),
      TaskDeclared: ({ task }) => record(taskDeclaration(g, task)),
      TaskEdited: ({ task }) =>
        record(
          `TaskEdited({ task: ${g.tasks.id(task.id)}, deps: Set(${task.deps.map((id) => g.tasks.id(id)).join(", ")}), parent: ${task.parent === null ? -1 : g.tasks.id(task.parent)}, gate: ${task.kind === "gate"} })`
        ),
      TaskCanceled: ({ taskId }) => record(`TaskCanceled(${g.tasks.id(taskId)})`),
      ProposalAccepted: ({ task }) => record(taskDeclaration(g, task)),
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

        return record(
          `AttemptStarted({ task: ${g.tasks.id(attempt.taskId)}, session: ${g.sessions.id(attempt.sessionId)}, ref: ${ref}, mergeBase: ${quintText(
            Match.value(attempt.cause).pipe(
              Match.tag("MergeConflict", (cause) => cause.base),
              Match.orElse(() => "")
            )
          )} })`
        );
      },
      AttemptProgressed: ({ attemptId }) => record(`AttemptProgressed(${g.attemptId(attemptId)})`),
      AttemptClaimed: ({ attemptId, claim }) =>
        record(
          `AttemptClaimed({ attempt: ${g.attemptId(attemptId)}, sha: ${g.heads.id(claim.head)}, disposed: ${claim.decisions.some((decision) => decision.includes(claim.head))} })`
        ),
      ClaimApproved: ({ attemptId }) => record(`ClaimApproved(${g.attemptId(attemptId)})`),
      ClaimHandedUp: ({ attemptId }) => record(`ClaimHandedUp(${g.attemptId(attemptId)})`),
      AttemptBlocked: ({ attemptId, on, revision }) => {
        g.blockRevisions.set(attemptId, revision);

        return record(
          `AttemptBlocked({ attempt: ${g.attemptId(attemptId)}, on: Set(${on.map((id) => g.tasks.id(id)).join(", ")}) })`
        );
      },
      AttemptUnblocked: ({ attemptId, cause }) =>
        record(
          `AttemptUnblocked({ attempt: ${g.attemptId(attemptId)}, cause: ${JSON.stringify(cause)}, turn: ${unblockTurn(g, attemptId, companions)}, fresh: ${cause === "Accepted" || unblockFresh(g, attemptId, companions)} })`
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
      NotificationQueued: ({ notification }) =>
        record(
          `NotificationQueued({ id: ${g.notifications.id(notification.id)}, kind: ${JSON.stringify(notificationKind(g, notification))} })`
        ),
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
        g.messages.set(message.id, {
          revision: message.revision,
          attemptId: Predicate.isTagged(message.target, "Worker") ? message.target.attemptId : null,
        });

        return answered(g, message).map((kind) => g.event(host, kind));
      },
      OperatorMessageResolved: () => [],
      PeerMessage: () => [],
      NavigatorAttached: ({ sessionId }) => {
        g.navigator = sessionId;

        return record(`NavigatorAttached(${g.sessions.id(sessionId)})`);
      },
      NavigatorReleased: ({ sessionId, reason }) => {
        g.navigator = null;

        return record(
          `NavigatorReleased({ session: ${g.sessions.id(sessionId)}, reason: ${JSON.stringify(reason)} })`
        );
      },
      NavigatorWatched: (e) => record(watched(g, e)),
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

/** A Lead Turn's end opens or joins the Navigator's window; without a Navigator it is no model event. */
export const mapLeadTurnEnd = (g: ReplayGroup, turn: Turn, host: string): Array<string> => {
  if (g.navigator === null || g.lead !== turn.sessionId) return [];

  if (host !== g.owner)
    throw new Error("A Lead Turn was not committed by the Constellation's owner");

  return [g.event(host, `LeadTurnEnded(${g.turns.id(turn.id)})`)];
};
