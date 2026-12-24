import {
  Attempt,
  type AttemptId,
  Constellation,
  ConstellationEvent,
  Inspection,
  type ConstellationId,
  ConstellationDigest,
  ConstellationHandover,
  type ConstellationNotification,
  type ConstellationQuestion,
  type MessageHold,
  type MessageRoute,
  PendingOperatorMessage,
  type DomainEvent,
  LEAD_QUESTION_ATTEMPT_ID,
  liveQuestions,
  OpenQuestion,
  type TaskDefinition,
  type SessionId,
  type TaskId,
  type TurnId,
  Task,
} from "@polaris/protocol";
import {
  foldLoopSources,
  type LoopSources,
  planSources,
  proposalSources,
  updatedTaskSources,
  type TaskSources,
  type TextSources,
} from "../constellation/taskSources.ts";
import { initialRecord } from "../constellation/initialRecord.ts";
import { releasedToUser } from "./releasedQuestions.ts";
import { attemptData, declaredTaskData, graphData, graphStateData } from "../constellation/data.ts";
import { queueLeadNotification } from "../constellation/delivery/leadDigest.ts";
import { foldLoop, syncLoops } from "../constellation/loop/fold.ts";
import { acceptanceLoop, dispatchLoop } from "../constellation/loop/model.ts";
import { projectTasks } from "../constellation/projections.ts";
import { Predicate } from "effect";
import { reviewSources, settlementSources } from "../constellation/logbookSources.ts";
import { answerNotificationSources, operatorSources, withOutcome } from "./operatorSources.ts";
import { foldNavigatorWatch, type NavigatorWatch } from "./navigatorWatch.ts";
import { inspectionPatch } from "./inspectionPatch.ts";

/** A wait a worker declared with the `wait` tool, folded with when it arrived (ENG-742). */
export interface DeclaredWait {
  readonly on: string;
  readonly until: string;
  readonly at: string;
}

export interface GraphQuestion {
  readonly attemptId: AttemptId;
  readonly question: ConstellationQuestion;
  readonly answer: string | null;
  readonly answerMessageId?: string;
  /** The Navigator passed it up: it waits on the user, who alone may answer it (ADR 0124). */
  readonly escalated: boolean;
}

export interface MessageHoldState {
  readonly hold: MessageHold;
  readonly route: { readonly sessionId: SessionId; readonly route: MessageRoute } | null;
}

export interface ConstellationRecord {
  readonly graph: Constellation;
  /** Who named the Constellation: the Lead it started with, or the Navigator that started it. */
  readonly nameSources: TextSources;
  readonly taskSources: TaskSources;
  readonly loopSources: ReadonlyMap<TaskId, LoopSources>;
  /** Inspector at each Inspection start, including those superseded on the same Attempt. */
  readonly inspectors: ReadonlyMap<string, SessionId>;
  readonly handUpAuthors: ReadonlyMap<AttemptId, SessionId>;
  readonly promoted: ReadonlySet<TaskId>;
  readonly proposals: ReadonlyMap<
    string,
    { readonly by: AttemptId; readonly task: TaskDefinition }
  >;
  readonly questions: ReadonlyMap<string, GraphQuestion>;
  readonly messages: ReadonlyMap<
    string,
    Extract<ConstellationEvent, { _tag: "OperatorMessageSent" }>
  >;
  readonly sentMessages: ConstellationRecord["messages"];
  readonly broadcastAttempts: ReadonlyMap<string, ReadonlyArray<AttemptId>>;
  readonly outcomeSources: ReadonlyMap<AttemptId, ReadonlyArray<SessionId> | undefined>;
  readonly operatorSources: ReadonlyMap<string, ReadonlyArray<SessionId> | undefined>;
  readonly messageTargets: ReadonlyMap<string, ReadonlyArray<SessionId>>;
  /** Held operator messages by id, with the route each got once its recipient started. */
  readonly holds: ReadonlyMap<string, MessageHoldState>;
  readonly handoverRequest: Extract<ConstellationEvent, { _tag: "LeadHandoverRequested" }> | null;
  readonly peers: ReadonlyMap<string, Extract<ConstellationEvent, { _tag: "PeerMessage" }>>;
  readonly inputDeliveries: ReadonlySet<string>;
  readonly blockRevisions: ReadonlyMap<AttemptId, number>;
  readonly stale: ReadonlyMap<AttemptId, string>;
  readonly delivered: ReadonlySet<string>;
  readonly interruptions: ReadonlyMap<
    AttemptId,
    Extract<ConstellationEvent, { _tag: "AttemptInterrupted" }>
  >;
  readonly handoverStopped: ReadonlySet<AttemptId>;
  readonly recoveries: ReadonlySet<string>;
  readonly progress: ReadonlyMap<
    AttemptId,
    Extract<ConstellationEvent, { _tag: "AttemptProgressed" }>
  >;
  /** Each Attempt's latest declared wait; `constellation/waiting.ts` decides whether it holds. */
  readonly waits: ReadonlyMap<AttemptId, DeclaredWait>;
  /** When each proposal, progress note and operator message arrived, by `kindKey`. */
  readonly stamps: ReadonlyMap<string, string>;
  /** Every notification queued, so a digest can carry its items after delivery. */
  readonly notifications: ReadonlyMap<string, ConstellationNotification>;
  readonly digests: ReadonlyArray<ConstellationDigest>;
  /** Digests steered into a working Lead Turn, by that Turn's id. */
  readonly steeredDigests: ReadonlySet<TurnId>;
  /** The key of the last stall audit the Lead received; the same stalled state is noted once. */
  readonly lastAudit: string | null;
  /** Attempts a stall audit named as holding a slot with no first Turn; each is named once. */
  readonly slotStalls: ReadonlySet<AttemptId>;
  readonly handovers: ReadonlyArray<ConstellationHandover>;
  /** What its Navigator has been shown (`navigatorWatch.ts`); null without a Navigator. */
  readonly watch: NavigatorWatch | null;
}

/** The key a stamp is kept under: `proposal`, `progress` or `message`, then the id. */
export const stampKey = (kind: "proposal" | "progress" | "message", id: string) => `${kind}:${id}`;

const stamped = (record: ConstellationRecord, key: string, at: string) =>
  new Map([...record.stamps, [key, at]]);

export const constellationOf = (event: DomainEvent): ConstellationId | null =>
  "constellationId" in event ? event.constellationId : null;

export const graphEvent = (event: DomainEvent): ConstellationEvent | null => {
  if (!("constellationId" in event)) return null;

  return event;
};

/** What the switch looked like: C9's structured part, kept with the handover. */
const handoverOf = (
  record: ConstellationRecord,
  e: Extract<ConstellationEvent, { _tag: "LeadChanged" }>,
  at: string
) =>
  new ConstellationHandover({
    from: e.from,
    to: e.to,
    summary: e.summary,
    revision: e.revision,
    at,
    projections: projectTasks(record),
    inFlight: record.graph.attempts.flatMap((a) =>
      a.state === "working" || a.state === "blocked" || a.state === "review" ? [a.id] : []
    ),
    questions: [...record.notifications.values()].filter(
      ({ item }) =>
        Predicate.isTagged(item, "Question") &&
        record.graph.openQuestions.some(
          (q) => q.attemptId === item.attemptId && q.question.id === item.question.id
        )
    ),
    undelivered: [...record.messages.values()].map((m) => pendingMessage(record, m)),
  });

/** An unresolved operator message with when it was sent. */
export const pendingMessage = (
  record: ConstellationRecord,
  m: Extract<ConstellationEvent, { _tag: "OperatorMessageSent" }>
) =>
  new PendingOperatorMessage({
    id: m.id,
    authority: m.authority,
    target: m.target,
    text: m.text,
    at: record.stamps.get(stampKey("message", m.id)) ?? record.graph.updatedAt,
  });

export const inputDeliveryKey = (id: string, sessionId: SessionId) =>
  JSON.stringify([id, sessionId]);

export const peerMessageId = (e: Extract<ConstellationEvent, { _tag: "PeerMessage" }>) =>
  `${e.constellationId}:${e.revision}:peer`;

export const questionKey = (attemptId: AttemptId, id: string) => JSON.stringify([attemptId, id]);

const replace = <A extends { readonly id: string }>(items: ReadonlyArray<A>, next: A) =>
  items.some((item) => item.id === next.id)
    ? items.map((item) => (item.id === next.id ? next : item))
    : [...items, next];

/** A declared or edited Task, and the Loop it declares (ADR 0122). */
const declared = (graph: Constellation, task: Task, at: string) =>
  syncLoops(new Constellation({ ...graphData(graph), tasks: replace(graph.tasks, task) }), at);

const patchAttempt = (
  record: ConstellationRecord,
  event: { readonly attemptId: AttemptId; readonly attemptRevision: number },
  patch: Partial<typeof Attempt.Type>
) => {
  const current = record.graph.attempts.find((a) => a.id === event.attemptId);

  return current === undefined
    ? record.graph.attempts
    : replace(
        record.graph.attempts,
        new Attempt({ ...attemptData(current), ...patch, revision: event.attemptRevision })
      );
};

const INSPECTION_ROUTES = {
  lead: "approved",
  accepted: "accepted",
  sent_back: "sent_back",
} as const;

/** The head an in-review Claim had when this Claim amends it. */
const amendedHead = (record: ConstellationRecord, id: AttemptId) => {
  const current = record.graph.attempts.find((a) => a.id === id);

  return current?.state === "review" ? (current.claim?.head ?? null) : null;
};

/** Fold durable graph and delivery metadata; no lifecycle or readiness is inferred here. */
export const foldConstellation = (
  record: ConstellationRecord | undefined,
  event: ConstellationEvent,
  at: string
): ConstellationRecord | undefined => {
  if (Predicate.isTagged(event, "ConstellationStarted")) return initialRecord(event.constellation);

  if (record === undefined) return undefined;
  let next = record;

  let graph = new Constellation({
    ...graphData(record.graph),
    revision: event.revision,
    updatedAt: at,
  });

  const declarePlan = (e: Extract<ConstellationEvent, { _tag: "TaskDeclared" | "TaskEdited" }>) => {
    const sources = updatedTaskSources(record.taskSources, e.task, planSources(record.graph, e.by));
    next = { ...next, taskSources: sources };
    graph = declared(graph, e.task, at);
  };

  ConstellationEvent.match(event, {
    ConstellationStarted: () => {},
    ConstellationStateChanged: (e) => {
      graph = new Constellation(graphStateData(graph, e.state, e.by));
    },
    LeadHandoverRequested: (e) => {
      next = { ...next, handoverRequest: e };
    },
    LeadHandoverCancelled: (e) => {
      if (next.handoverRequest?.requestId === e.requestId)
        next = { ...next, handoverRequest: null };
    },
    LeadChanged: (e) => {
      next = { ...next, handoverRequest: null };
      graph = new Constellation({ ...graphData(graph), leadSessionId: e.to });
      next = { ...next, handovers: [...next.handovers, handoverOf(record, e, at)] };
    },
    LeadTargetChanged: (e) => {
      graph = new Constellation({
        ...graphData(graph),
        leadBranch: e.branch,
        leadCheckout: e.leadCheckout ?? graph.leadCheckout,
      });
    },
    TaskDeclared: (e) => declarePlan(e),
    TaskEdited: (e) => declarePlan(e),
    TaskCanceled: (e) => {
      graph = new Constellation({
        ...graphData(graph),
        tasks: graph.tasks.map((t) =>
          t.id === e.taskId
            ? new Task({ ...declaredTaskData(t), canceled: true, revision: e.taskRevision })
            : t
        ),
        attempts: graph.attempts.map((a) =>
          a.state === "blocked"
            ? new Attempt({
                ...attemptData(a),
                blockedOn: a.blockedOn.filter((id) => id !== e.taskId),
              })
            : a
        ),
      });
    },
    TaskProposed: (e) => {
      next = {
        ...next,
        proposals: new Map([...next.proposals, [e.proposalId, { by: e.by, task: e.task }]]),
        stamps: stamped(next, stampKey("proposal", e.proposalId), at),
      };
    },
    ProposalAccepted: (e) => {
      const proposals = new Map(next.proposals);
      proposals.delete(e.proposalId);
      next = {
        ...next,
        proposals,
        taskSources: updatedTaskSources(
          record.taskSources,
          e.task,
          proposalSources(record, e.proposalId)
        ),
      };
      graph = declared(graph, e.task, at);
    },
    ProposalDeclined: (e) => {
      const proposals = new Map(next.proposals);
      proposals.delete(e.proposalId);
      next = { ...next, proposals };
    },
    AttemptStarted: ({ attempt }) => {
      const membership = attempt.dispatchedInLoop ?? dispatchLoop(graph, attempt.taskId);

      const started =
        membership === attempt.dispatchedInLoop
          ? attempt
          : new Attempt({ ...attemptData(attempt), dispatchedInLoop: membership });

      graph = new Constellation({
        ...graphData(graph),
        attempts: replace(graph.attempts, started),
        pausedStarts:
          graph.state === "paused" ? [...(graph.pausedStarts ?? []), started.id] : undefined,
      });
    },
    AttemptProgressed: (e) => {
      graph = new Constellation({ ...graphData(graph), attempts: patchAttempt(next, e, {}) });
      next = {
        ...next,
        progress: new Map([...next.progress, [e.attemptId, e]]),
        stamps: stamped(next, stampKey("progress", e.attemptId), at),
        waits:
          e.waiting == null
            ? next.waits
            : new Map([...next.waits, [e.attemptId, { ...e.waiting, at }]]),
      };
    },
    AttemptClaimed: (e) => {
      graph = new Constellation({
        ...graphData(graph),
        attempts: patchAttempt(next, e, {
          state: "review",
          claim: e.claim,
          claimedAt: at,
          claimRevision: e.attemptRevision,
          claimConstellationRevision: e.revision,
          previousClaimHead: amendedHead(next, e.attemptId),
          approvedByUserAt: null,
          reviewedBy: null,
          handedUpAt: null,
          handedUpReason: null,
          nudgedAt: null,
        }),
      });
    },
    ClaimApproved: (e) => {
      graph = new Constellation({
        ...graphData(graph),
        attempts: patchAttempt(next, e, { approvedByUserAt: e.at, reviewedBy: e.actor ?? null }),
      });
    },
    ClaimHandedUp: (e) => {
      next = {
        ...next,
        handUpAuthors: new Map(next.handUpAuthors).set(e.attemptId, graph.leadSessionId),
      };
      graph = new Constellation({
        ...graphData(graph),
        attempts: patchAttempt(next, e, { handedUpAt: e.at, handedUpReason: e.reason }),
      });
    },
    AttemptBlocked: (e) => {
      next = {
        ...next,
        blockRevisions: new Map([...next.blockRevisions, [e.attemptId, e.revision]]),
      };
      graph = new Constellation({
        ...graphData(graph),
        attempts: patchAttempt(next, e, {
          state: "blocked",
          blockedOn: e.on,
          blockedReason: e.reason,
          blockedAt: e.at,
        }),
      });
    },
    AttemptUnblocked: (e) => {
      graph = new Constellation({
        ...graphData(graph),
        attempts: patchAttempt(next, e, {
          state: "working",
          blockedOn: [],
          blockedReason: null,
          blockedAt: null,
          nudgedAt: null,
        }),
      });
    },
    AttemptNudged: (e) => {
      graph = new Constellation({
        ...graphData(graph),
        attempts: patchAttempt(next, e, { nudgedAt: e.at }),
      });
    },
    AttemptInterrupted: (e) => {
      next = { ...next, interruptions: new Map([...next.interruptions, [e.attemptId, e]]) };
    },
    AttemptStale: (e) => {
      next = { ...next, stale: new Map([...next.stale, [e.attemptId, e.at]]) };
    },
    AttemptFresh: (e) => {
      const stale = new Map(next.stale);
      stale.delete(e.attemptId);
      next = { ...next, stale };
    },
    AttemptAccepted: (e) => {
      next = withOutcome(next, e.attemptId, planSources(graph, e.by));
      graph = new Constellation({
        ...graphData(graph),
        attempts: patchAttempt(next, e, {
          state: "accepted",
          mergedHead: e.mergedHead,
          acceptedInLoop:
            e.acceptedInLoop === undefined
              ? acceptanceLoop(graph.attempts.find((a) => a.id === e.attemptId))
              : e.acceptedInLoop,
          receipts: e.receipts,
          evidence: e.evidence,
          acceptFindings: e.findings ?? [],
          failedChecks: e.failedChecks ?? [],
          endedAt: at,
        }),
      });
    },
    AttemptRejected: (e) => {
      next = withOutcome(next, e.attemptId, reviewSources(record, e));
      graph = new Constellation({
        ...graphData(graph),
        attempts: patchAttempt(next, e, {
          state: "rejected",
          rejectionReason: e.reason,
          rejectedBy: e.by ?? null,
          reviewedBy: e.actor ?? null,
          endedAt: at,
        }),
      });
    },
    InspectionStarted: (e) => {
      next = { ...next, inspectors: new Map(next.inspectors).set(e.inspectionId, e.sessionId) };
      graph = new Constellation({
        ...graphData(graph),
        attempts: patchAttempt(next, e, {
          inspection: new Inspection({
            id: e.inspectionId,
            sessionId: e.sessionId,
            head: e.head,
            accept: e.accept,
            state: "pending",
            reason: null,
            startedAt: e.at,
            endedAt: null,
          }),
        }),
      });
    },
    InspectionRecorded: (e) => {
      graph = new Constellation({
        ...graphData(graph),
        attempts: patchAttempt(
          next,
          e,
          inspectionPatch(next, e, {
            state: INSPECTION_ROUTES[e.route],
            reason: e.reason,
            mergeRefusal: e.mergeRefusal,
            endedAt: e.at,
          })
        ),
      });
    },
    InspectionEnded: (e) => {
      graph = new Constellation({
        ...graphData(graph),
        attempts: patchAttempt(
          next,
          e,
          inspectionPatch(next, e, {
            state: e.cause === "lost" ? "lost" : "superseded",
            reason: e.reason,
            endedAt: e.at,
          })
        ),
      });
    },
    AttemptSettled: (e) => {
      next = withOutcome(next, e.attemptId, settlementSources(graph, e));

      if (e.reason === "stopped by handover")
        next = { ...next, handoverStopped: new Set([...next.handoverStopped, e.attemptId]) };
      graph = new Constellation({
        ...graphData(graph),
        attempts: patchAttempt(next, e, {
          state: e.outcome,
          settleReason: e.reason,
          failureKind: e.failureKind,
          resetsAt: e.resetsAt,
          endedAt: at,
        }),
      });
    },
    GatePromoted: (e) => {
      next = { ...next, promoted: new Set([...next.promoted, e.taskId]) };
      graph = new Constellation({
        ...graphData(graph),
        tasks: graph.tasks.map((t) =>
          t.id === e.taskId
            ? new Task({ ...declaredTaskData(t), canceled: t.canceled, revision: e.taskRevision })
            : t
        ),
      });
    },
    NotificationQueued: (e) => {
      next = {
        ...queueLeadNotification(next, graph, e),
        operatorSources: answerNotificationSources(next, e.notification),
      };
      graph = next.graph;

      if (e.replayedQuestion !== true && Predicate.isTagged(e.notification.item, "Question")) {
        const { attemptId, question } = e.notification.item;
        graph = new Constellation({
          ...graphData(graph),
          openQuestions: [
            ...graph.openQuestions,
            new OpenQuestion({
              attemptId,
              question,
              askedAt: e.notification.queuedAt,
              routedTo: e.notification.item.routedTo,
            }),
          ],
        });
        next = {
          ...next,
          questions: new Map([
            ...next.questions,
            [
              questionKey(attemptId, question.id),
              { attemptId, question, answer: null, escalated: false },
            ],
          ]),
        };
      }
    },
    LeadNotified: (e) => {
      graph = new Constellation({
        ...graphData(graph),
        pendingNotifications: graph.pendingNotifications.filter((n) => !e.items.includes(n.id)),
      });
      next = {
        ...next,
        delivered: new Set([...next.delivered, ...e.items]),
        steeredDigests: e.steered
          ? new Set([...next.steeredDigests, e.turnId])
          : next.steeredDigests,
        lastAudit: e.audit?.key ?? next.lastAudit,
        slotStalls:
          (e.audit?.slots ?? []).length === 0
            ? next.slotStalls
            : new Set([...next.slotStalls, ...(e.audit?.slots ?? [])]),
        digests: [
          ...next.digests,
          new ConstellationDigest({
            turnId: e.turnId,
            steered: e.steered,
            leadSessionId: e.leadSessionId,
            revision: e.revision,
            at,
            items: e.items.flatMap((id) => {
              const n = next.notifications.get(id);

              return n === undefined ? [] : [n];
            }),
            audit: e.audit,
          }),
        ],
      };
    },
    OperatorMessageSent: (e) => {
      // Navigator messages are covered by NavigatorWatched, not by worker delivery.
      if (Predicate.isTagged(e.target, "Navigator")) return;

      const recipients = graph.attempts.filter(
        (a) =>
          (Predicate.isTagged(e.target, "Worker") && a.id === e.target.attemptId) ||
          (Predicate.isTagged(e.target, "All") &&
            (a.state === "working" || a.state === "blocked" || a.state === "review"))
      );

      next = {
        ...next,
        broadcastAttempts: Predicate.isTagged(e.target, "All")
          ? new Map([...next.broadcastAttempts, [e.id, recipients.map((a) => a.id)]])
          : next.broadcastAttempts,
        messageTargets: new Map([
          ...next.messageTargets,
          [e.id, recipients.map((a) => a.sessionId)],
        ]),
        messages: new Map([...next.messages, [e.id, e]]),
        sentMessages: new Map([...next.sentMessages, [e.id, e]]),
        operatorSources: new Map([...next.operatorSources, [e.id, operatorSources(record, e)]]),
        stamps: stamped(next, stampKey("message", e.id), at),
      };

      const attemptId = Predicate.isTagged(e.target, "Worker")
        ? e.target.attemptId
        : Predicate.isTagged(e.target, "Lead")
          ? LEAD_QUESTION_ATTEMPT_ID
          : undefined;

      if (e.questionId !== null && attemptId !== undefined) {
        const key = questionKey(attemptId, e.questionId);
        const question = next.questions.get(key);
        graph = new Constellation({
          ...graphData(graph),
          openQuestions: graph.openQuestions.filter(
            (q) => q.attemptId !== attemptId || q.question.id !== e.questionId
          ),
        });

        if (question !== undefined)
          next = {
            ...next,
            questions: new Map([
              ...next.questions,
              [key, { ...question, answer: e.text, answerMessageId: e.id }],
            ]),
          };
      }
    },
    OperatorMessageHeld: (e) => {
      next = {
        ...next,
        holds: new Map([...next.holds, [e.id, { hold: e.hold, route: null }]]),
        messageTargets: new Map([...next.messageTargets, [e.id, []]]),
      };
    },
    OperatorMessageRouted: (e) => {
      const held = next.holds.get(e.id);

      if (held === undefined) return;
      next = {
        ...next,
        holds: new Map([
          ...next.holds,
          [e.id, { ...held, route: { sessionId: e.sessionId, route: e.route } }],
        ]),
        messageTargets: new Map([...next.messageTargets, [e.id, [e.sessionId]]]),
      };
    },
    OperatorMessageResolved: (e) => {
      const messages = new Map(next.messages);
      messages.delete(e.id);
      const holds = new Map(next.holds);
      holds.delete(e.id);
      next = { ...next, messages, holds };
    },
    PeerMessage: (e) => {
      next = { ...next, peers: new Map([...next.peers, [peerMessageId(e), e]]) };
    },
    WorkerInputDelivered: (e) => {
      const peers = new Map(next.peers);
      const peer = peers.get(e.id);

      if (
        peer !== undefined &&
        graph.attempts.some((a) => a.id === peer.to && a.sessionId === e.sessionId)
      )
        peers.delete(e.id);
      next = {
        ...next,
        peers,
        inputDeliveries: new Set([...next.inputDeliveries, inputDeliveryKey(e.id, e.sessionId)]),
      };
    },
    LoopChecked: (e) => {
      graph = foldLoop(graph, e);
    },
    LoopCheckStarted: (e) => {
      graph = foldLoop(graph, e);
    },
    LoopCheckSpawned: (e) => {
      graph = foldLoop(graph, e);
    },
    LoopCheckSettled: (e) => {
      graph = foldLoop(graph, e);
    },
    LoopRoundStarted: (e) => {
      graph = foldLoop(graph, e);
    },
    LoopExited: (e) => {
      graph = foldLoop(graph, e);
    },
    LoopStopped: (e) => {
      graph = foldLoop(graph, e);
    },
    LoopCapRaised: (e) => {
      graph = foldLoop(graph, e);
    },
    LoopTightened: (e) => {
      graph = foldLoop(graph, e);
    },
    LoopRecheckRequested: (e) => {
      graph = foldLoop(graph, e);
    },
    LoopEnded: (e) => {
      graph = foldLoop(graph, e);
    },
    LoopHandedUp: (e) => {
      graph = foldLoop(graph, e);
    },
    // A note lives only in the Logbook's fold (`constellation/logbook`).
    LogbookNoted: () => {},
    NavigatorAttached: (e) => {
      next = { ...next, nameSources: [e.sessionId] };
      graph = new Constellation({ ...graphData(graph), navigatorSessionId: e.sessionId });
    },
    NavigatorReleased: (e) => {
      if (graph.navigatorSessionId === e.sessionId)
        graph = new Constellation({
          ...graphData(graph),
          navigatorSessionId: null,
          openQuestions: releasedToUser(graph.openQuestions, () => true),
        });
    },
    NavigatorWatched: () => {},
    LeadProseChecked: () => {},
    QuestionEscalated: (e) => {
      const key = questionKey(e.attemptId, e.questionId);
      const question = next.questions.get(key);
      graph = new Constellation({
        ...graphData(graph),
        openQuestions: releasedToUser(
          graph.openQuestions,
          (q) => q.attemptId === e.attemptId && q.question.id === e.questionId
        ),
      });

      if (question !== undefined)
        next = {
          ...next,
          questions: new Map([...next.questions, [key, { ...question, escalated: true }]]),
        };
    },
    AttemptRecoveryContinued: (e) => {
      next = {
        ...next,
        recoveries: new Set([...next.recoveries, JSON.stringify([e.attemptId, e.interruptionId])]),
      };
      graph = new Constellation({ ...graphData(graph), attempts: patchAttempt(next, e, {}) });
    },
  });

  const watch = foldNavigatorWatch(
    record.watch,
    event,
    at,
    record.graph.leadSessionId,
    record.sentMessages
  );

  if (watch !== next.watch) next = { ...next, watch };

  const open = liveQuestions(graph.openQuestions, graph.attempts);

  if (open.length !== graph.openQuestions.length)
    graph = new Constellation({ ...graphData(graph), openQuestions: open });

  return { ...next, graph, loopSources: foldLoopSources(record, event) };
};
