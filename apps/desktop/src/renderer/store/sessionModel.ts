/**
 * One open Agent Session in the renderer: the session, its Turns with their
 * completed items (in the order they started), pending approvals, and the live
 * state of items still in progress (`Delta` text and `ItemProgress`).
 */
import {
  applyLiveDelta,
  type Sequence,
  type ApprovalDecision,
  type ApprovalRequest,
  type DomainEvent,
  type EventEnvelope,
  inStartOrder,
  placeItem,
  type RequestId,
  type SessionId,
  type SessionStreamItem,
  type Subagent,
  type Turn,
  type TurnDetail,
  type TurnItem,
  type TurnPage,
} from "@polaris/protocol";
import { Match } from "effect";
import type { SessionData } from "./plain.ts";
import { foldComments, type SessionComment } from "./sessionComments.ts";
import { foldAsides, type SessionAside, withAsideDelta } from "./sessionAsides.ts";
import { foldQueue, type SessionQueuedTurn } from "./sessionQueue.ts";

/** An item still in progress: the latest `ItemProgress`, plus text streamed as deltas. */
export interface LiveItem {
  readonly item: TurnItem | null;
  readonly text: string;
  /** Streamed command output, its last `LIVE_OUTPUT_CAP` chars at most (`capOutput`). */
  readonly output: string;
  /** The "\n"s in all the output streamed, what the cap dropped too; unset, count `output`'s. */
  readonly outputNewlines?: number | undefined;
}

/** Live output kept per command; the completed item carries all of it. */
export const LIVE_OUTPUT_CAP = 256 * 1024;

/** How many "\n" `text` holds, without splitting it. */
export const countNewlines = (text: string): number => {
  let count = 0;

  for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1)) count++;

  return count;
};

/**
 * `output`'s last `cap` chars, from the first line that starts in them; a single line
 * longer than that is cut mid-line.
 */
export const capOutput = (output: string, cap: number = LIVE_OUTPUT_CAP): string => {
  if (output.length <= cap) return output;
  const from = output.length - cap;
  const lineStart = output.indexOf("\n", from - 1) + 1;

  return lineStart === 0 || lineStart >= output.length
    ? output.slice(from)
    : output.slice(lineStart);
};

const withOutput = (live: LiveItem, text: string): LiveItem => ({
  ...live,
  output: capOutput(live.output + text),
  outputNewlines: (live.outputNewlines ?? countNewlines(live.output)) + countNewlines(text),
});

/** A Subagent the Turn spawned, with its own items (completed and in progress). */
export interface SubagentView {
  readonly subagent: Subagent;
  readonly items: ReadonlyArray<TurnItem>;
  readonly live: ReadonlyMap<string, LiveItem>;
}

export interface TurnView {
  readonly turn: Turn;
  /** Completed items, in the order they started (`placeItem`). */
  readonly items: ReadonlyArray<TurnItem>;
  /** Keyed by item id; an item leaves when its `TurnItemCompleted` arrives. */
  readonly live: ReadonlyMap<string, LiveItem>;
  /** The Subagents it spawned, in the order they started; their items never mix with the Turn's. */
  readonly subagents: ReadonlyArray<SubagentView>;
  /** Stop's progress since the Turn last arrived whole; absent reads as the Turn's own fields. */
  readonly interrupt?: TurnInterrupt;
}

/** Stop on a Turn: when it was asked (`InterruptRequested`), and when its grace ran out unstopped. */
export interface TurnInterrupt {
  readonly requestedAt: string | null;
  readonly unconfirmedAt: string | null;
}

/** The Turn's Stop, folded from its events over the fields it arrived with. */
export const turnInterrupt = (view: TurnView): TurnInterrupt =>
  view.interrupt ?? {
    requestedAt: view.turn.interruptRequestedAt ?? null,
    unconfirmedAt: view.turn.interruptUnconfirmedAt ?? null,
  };

export interface SessionModel {
  readonly sequence: Sequence;
  readonly synchronized: boolean;
  /** Bumped each time the feed reopens or its Host leaves `connected`; absent reads as 0. */
  readonly feedEpoch?: number;
  readonly session: SessionData | null;
  readonly turns: ReadonlyArray<TurnView>;
  readonly pendingApprovals: ReadonlyArray<ApprovalRequest>;
  /** Secret Requests that ended while this feed was open, so their cards say how (ADR 0089). */
  readonly settledSecrets?: ReadonlyArray<SettledSecret>;
  /** Write approvals answered or withdrawn while this feed was open: their cards collapse to a line. */
  readonly settledWrites?: ReadonlyArray<SettledWrite>;
  /** The session's Comments (ADR 0113), in the order they were added; absent reads as none. */
  readonly comments?: ReadonlyArray<SessionComment>;
  /** Turns waiting in the session's queue (ENG-941), first in first out; absent reads as none. */
  readonly queuedTurns?: ReadonlyArray<SessionQueuedTurn>;
  /** The session's Asides (ADR 0125), oldest first; absent reads as none. */
  readonly asides?: ReadonlyArray<SessionAside>;
}

/** How a Secret Request ended: its value saved, declined, or withdrawn (a timeout too). */
export type SecretOutcome = "provided" | "declined" | "ended";

export interface SettledSecret {
  readonly request: ApprovalRequest;
  readonly outcome: SecretOutcome;
}

/** How a write approval ended: allowed, denied with the user's reason, or withdrawn unanswered. */
export type WriteOutcome =
  | { readonly kind: "allowed" }
  | { readonly kind: "denied"; readonly reason: string | null }
  | {
      readonly kind: "expired";
      readonly by: "harness" | "daemon";
      /** The Daemon's withdrawal reason ("Interrupted", "The Turn ended"); null in older logs. */
      readonly reason: string | null;
    };

export interface SettledWrite {
  readonly request: ApprovalRequest;
  readonly outcome: WriteOutcome;
}

export const emptySessionModel: SessionModel = {
  // SAFETY: sequences start at 1, so 0 precedes every real one.
  sequence: 0 as Sequence,
  synchronized: false,
  session: null,
  turns: [],
  pendingApprovals: [],
};

const noLive: ReadonlyMap<string, LiveItem> = new Map();

/** A Turn as a Snapshot or a page of history sends it, with its items placed by start. */
const turnViewOf = (detail: TurnDetail): TurnView => ({
  turn: detail.turn,
  items: inStartOrder(detail.items),
  live: noLive,
  subagents: detail.subagents.map(({ subagent, items }) => ({
    subagent,
    items: inStartOrder(items),
    live: noLive,
  })),
});

const updateTurn = (
  model: SessionModel,
  turnId: string,
  change: (view: TurnView) => TurnView
): SessionModel => {
  const at = model.turns.findIndex((t) => t.turn.id === turnId);

  if (at === -1) return model;

  return { ...model, turns: model.turns.map((t, i) => (i === at ? change(t) : t)) };
};

const upsertTurn = (model: SessionModel, turn: Turn): SessionModel => {
  const at = model.turns.findIndex((t) => t.turn.id === turn.id);

  // A Turn arriving whole (started again by Continue, or ended) carries its own Stop fields.
  if (at !== -1)
    return updateTurn(model, turn.id, ({ items, live, subagents }) => ({
      turn,
      items,
      live,
      subagents,
    }));

  const turns = [...model.turns, { turn, items: [], live: noLive, subagents: [] }].sort(
    (a, b) => a.turn.index - b.turn.index
  );

  return { ...model, turns };
};

const patchSession = (model: SessionModel, fields: Partial<SessionData>): SessionModel =>
  model.session === null ? model : { ...model, session: { ...model.session, ...fields } };

const matchesRequest = (request: ApprovalRequest, sessionId: SessionId, requestId: RequestId) =>
  request.sessionId === sessionId && request.id === requestId;

/** An Allow or Answer can't settle a secret (the Daemon refuses both), so it reads as ended. */
const secretOutcomeOf = (decision: ApprovalDecision): SecretOutcome =>
  Match.value(decision).pipe(
    Match.tag("Provided", () => "provided" as const),
    Match.tag("Deny", () => "declined" as const),
    Match.orElse(() => "ended" as const)
  );

/** Older logs record a withdrawal as a Deny answered by "Harness" or "Daemon" (events.ts). */
const legacyWithdrawn = (resolvedBy: string): "harness" | "daemon" | undefined => {
  if (resolvedBy === "Harness") return "harness";

  return resolvedBy === "Daemon" ? "daemon" : undefined;
};

const writeOutcomeOf = (decision: ApprovalDecision, resolvedBy: string): WriteOutcome => {
  const legacy = legacyWithdrawn(resolvedBy);

  return Match.value(decision).pipe(
    Match.tag("Allow", (): WriteOutcome => ({ kind: "allowed" })),
    Match.tag("Deny", ({ reason }): WriteOutcome =>
      legacy === undefined
        ? { kind: "denied", reason }
        : { kind: "expired", by: legacy, reason: null }
    ),
    Match.orElse((): WriteOutcome => ({ kind: "expired", by: "daemon", reason: null }))
  );
};

interface Ending {
  readonly secret: SecretOutcome;
  readonly write: WriteOutcome;
}

/** Drops the request from pending; a Secret Request or a write is kept, settled, so its card stays. */
const settle = (
  model: SessionModel,
  sessionId: SessionId,
  requestId: RequestId,
  ending: Ending
): SessionModel => {
  const matches = (request: ApprovalRequest) => matchesRequest(request, sessionId, requestId);
  const request = model.pendingApprovals.find(matches);

  if (request === undefined) return model;

  const next = { ...model, pendingApprovals: model.pendingApprovals.filter((r) => !matches(r)) };

  // A request asked again after a resync replaces only its own earlier card.
  if (request.dataWrite !== undefined) {
    const others = (model.settledWrites ?? []).filter((s) => !matches(s.request));

    return { ...next, settledWrites: [...others, { request, outcome: ending.write }] };
  }

  if (request.kind !== "secret") return next;

  const others = (model.settledSecrets ?? []).filter((s) => !matches(s.request));

  return { ...next, settledSecrets: [...others, { request, outcome: ending.secret }] };
};

/** Turn or Subagent: what holds items and their live progress. */
export interface Holder {
  readonly items: ReadonlyArray<TurnItem>;
  readonly live: ReadonlyMap<string, LiveItem>;
}

const completeItem = <H extends Holder>(view: H, item: TurnItem): H => {
  const live = new Map(view.live);

  live.delete(item.id);

  return { ...view, items: placeItem(view.items, item), live };
};

/** One row of a Turn or Subagent: a completed item, or one still in progress. */
export type TurnEntry =
  | { readonly kind: "completed"; readonly id: string; readonly item: TurnItem }
  | { readonly kind: "live"; readonly id: string; readonly live: LiveItem };

const startOfEntry = (entry: TurnEntry): string | null =>
  entry.kind === "completed" ? entry.item.startedAt : (entry.live.item?.startedAt ?? null);

/**
 * Completed and live items together, in the order they started. A live item still
 * streaming only text has no start yet and goes last.
 */
export const entriesInStartOrder = (view: Holder): ReadonlyArray<TurnEntry> => {
  const entries: Array<TurnEntry> = view.items.map((item) => ({
    kind: "completed",
    id: item.id,
    item,
  }));

  for (const [id, live] of view.live) {
    const entry: TurnEntry = { kind: "live", id, live };
    const start = startOfEntry(entry);

    const before =
      start === null
        ? -1
        : entries.findIndex((e) => {
            const other = startOfEntry(e);

            return other !== null && other > start;
          });

    entries.splice(before === -1 ? entries.length : before, 0, entry);
  }

  return entries;
};

/** Changes one Subagent of a Turn; a no-op when the Turn or the Subagent isn't known. */
const updateSubagent = (
  model: SessionModel,
  turnId: string,
  subagentId: string,
  change: (view: SubagentView) => SubagentView
): SessionModel =>
  updateTurn(model, turnId, (view) => {
    const at = view.subagents.findIndex((s) => s.subagent.id === subagentId);

    if (at === -1) return view;

    return { ...view, subagents: view.subagents.map((s, i) => (i === at ? change(s) : s)) };
  });

/** A Subagent started (or was restated): added to its Turn, or its record replaced. */
const upsertSubagent = (model: SessionModel, subagent: Subagent): SessionModel =>
  updateTurn(model, subagent.turnId, (view) =>
    view.subagents.some((s) => s.subagent.id === subagent.id)
      ? {
          ...view,
          subagents: view.subagents.map((s) =>
            s.subagent.id === subagent.id ? { ...s, subagent } : s
          ),
        }
      : { ...view, subagents: [...view.subagents, { subagent, items: [], live: noLive }] }
  );

type Fold = (model: SessionModel) => SessionModel;

const same: Fold = (model) => model;

const fold = (event: DomainEvent): Fold =>
  Match.value(event).pipe(
    Match.tagsExhaustive({
      // Constellation events are projected in their own view.
      ConstellationStarted: () => same,
      ConstellationStateChanged: () => same,
      LeadChanged: () => same,
      LeadTargetChanged: () => same,
      LeadHandoverRequested: () => same,
      LeadHandoverCancelled: () => same,
      AttemptInterrupted: () => same,
      AttemptStale: () => same,
      AttemptFresh: () => same,
      WorkerInputDelivered: () => same,
      TaskDeclared: () => same,
      TaskEdited: () => same,
      TaskCanceled: () => same,
      TaskProposed: () => same,
      ProposalAccepted: () => same,
      ProposalDeclined: () => same,
      AttemptStarted: () => same,
      AttemptProgressed: () => same,
      ClaimApproved: () => same,
      ClaimHandedUp: () => same,
      AttemptBlocked: () => same,
      AttemptUnblocked: () => same,
      AttemptNudged: () => same,
      AttemptClaimed: () => same,
      AttemptAccepted: () => same,
      AttemptRejected: () => same,
      AttemptSettled: () => same,
      GatePromoted: () => same,
      NotificationQueued: () => same,
      LeadNotified: () => same,
      OperatorMessageSent: () => same,
      OperatorMessageHeld: () => same,
      OperatorMessageRouted: () => same,
      OperatorMessageResolved: () => same,
      PeerMessage: () => same,
      LogbookNoted: () => same,
      InspectionStarted: () => same,
      InspectionRecorded: () => same,
      InspectionEnded: () => same,
      NavigatorAttached: () => same,
      NavigatorReleased: () => same,
      NavigatorWatched: () => same,
      LeadProseChecked: () => same,
      QuestionEscalated: () => same,
      AttemptRecoveryContinued: () => same,
      LoopChecked: () => same,
      LoopCheckStarted: () => same,
      LoopCheckSpawned: () => same,
      LoopCheckSettled: () => same,
      LoopRoundStarted: () => same,
      LoopExited: () => same,
      LoopStopped: () => same,
      LoopCapRaised: () => same,
      LoopRecheckRequested: () => same,
      LoopEnded: () => same,
      LoopHandedUp: () => same,
      ResourceDeclared: () => same,
      ResourceRemoved: () => same,
      ResourceLeaseCanceled: () => same,
      ResourceLeaseQueued: () => same,
      ResourceLeased: () => same,
      ResourceReleased: () => same,

      WorkspaceRegistered: () => same,
      WorkspaceUpdated: () => same,
      WorkspaceRemoved: () => same,
      WorktreeDetected: () => same,
      WorktreeRemoved: () => same,
      TurnsAccepted:
        ({ throughIndex, throughUserTurn }): Fold =>
        (m) =>
          patchSession(m, {
            acceptedThroughIndex: throughIndex,
            acceptedThroughUserTurn: throughUserTurn,
          }),
      TurnsReverted: () => same,
      SessionPullRequestLinked:
        ({ pullRequest }): Fold =>
        (m) =>
          patchSession(m, { pullRequest }),
      // Review Checkouts, Risk Summaries and Verdicts: the Review UI keeps its own (M2-K, M2-F).
      ReviewCheckoutOpened: () => same,
      ReviewCheckoutChanged: () => same,
      ReviewCheckoutRemoved: () => same,
      RiskSummaryStarted: () => same,
      RiskSummaryLayerChanged: () => same,
      RiskFindingsRecorded: () => same,
      RiskFindingLinked: () => same,
      RiskFindingResolved: () => same,
      RiskSummaryEnded: () => same,
      VerdictRecorded: () => same,
      SweepStarted: () => same,
      SweepFinished: () => same,
      VulnerabilityRecorded: () => same,
      VulnerabilityFound: () => same,
      VulnerabilityUpdated: () => same,
      VulnerabilityDismissalProposed: () => same,
      VulnerabilityDismissed: () => same,
      VulnerabilityReopened: () => same,
      VulnerabilityFixed: () => same,
      VulnerabilitiesMerged: () => same,
      // Schedule events are the Host's (ENG-1512).
      ScheduleCreated: () => same,
      ScheduleChanged: () => same,
      SchedulePaused: () => same,
      ScheduleResumed: () => same,
      ScheduleCancelled: () => same,
      ScheduleHandedOff: () => same,
      ScheduleFired: () => same,
      ScheduleSkipped: () => same,
      ScheduleFailed: () => same,
      // Comments (ADR 0113) fold in `applyEnvelope` (`sessionComments.ts`).
      // Asides fold in `applyEnvelope` (`sessionAsides.ts`).
      AsideAsked: () => same,
      AsideAnswered: () => same,
      AsideFailed: () => same,
      AsideStopped: () => same,
      AsideCleared: () => same,
      CommentAdded: () => same,
      CommentEdited: () => same,
      CommentResolved: () => same,
      CommentReopened: () => same,
      CommentOutdated: () => same,
      // Queued Turns (ENG-941) fold in `applyEnvelope` (`sessionQueue.ts`).
      TurnQueued: () => same,
      QueuedTurnEdited: () => same,
      QueuedTurnCancelled: () => same,
      HostSessionStartLimitChanged: () => same,
      SessionGrantRemembered:
        ({ kind, scope }): Fold =>
        (m) =>
          scope === "session"
            ? patchSession(m, { grant: [...new Set([...(m.session?.grant ?? []), kind])] })
            : m,
      SessionStartLimitChanged:
        ({ limit }): Fold =>
        (m) =>
          patchSession(m, { startLimit: limit }),
      SessionCreated:
        ({ session }): Fold =>
        (m) => ({ ...m, session }),
      SessionStateChanged:
        ({ state, reason, resetsAt }): Fold =>
        (m) =>
          patchSession(m, {
            state,
            lastError: state === "failed" ? reason : (m.session?.lastError ?? null),
            limitResetsAt: state === "limited" ? (resetsAt ?? null) : null,
          }),
      SessionRenamed:
        ({ title }): Fold =>
        (m) =>
          patchSession(m, { title }),
      SessionNotified: () => same,
      SessionBackgroundCommandFailed: () => same,
      // Unseen is a Host feed's concern (`hostModel.ts`); an open session has nothing to show.
      SessionSeenChanged: () => same,
      SessionPinned:
        ({ pinnedAt }): Fold =>
        (m) =>
          patchSession(m, { pinnedAt }),
      SessionResumeAtResetChanged:
        ({ resumeAtReset }): Fold =>
        (m) =>
          patchSession(m, { resumeAtReset }),
      SessionCursorUpdated:
        ({ harnessCursor }): Fold =>
        (m) =>
          patchSession(m, { harnessCursor }),
      SessionModelChanged:
        ({ model, effort, serviceTier, daybreak }): Fold =>
        (m) =>
          patchSession(m, {
            model,
            effort,
            serviceTier: serviceTier ?? m.session?.serviceTier ?? null,
            daybreak: daybreak ?? m.session?.daybreak ?? false,
          }),
      SessionPermissionModeChanged:
        ({ permissionMode }): Fold =>
        (m) =>
          patchSession(m, { permissionMode }),
      SessionSetupChanged:
        ({ setup }): Fold =>
        (model) =>
          patchSession(model, { worktreeSetup: setup }),
      SessionContextUsed:
        ({ usage }): Fold =>
        (m) =>
          patchSession(m, { contextUsage: usage }),
      SessionCompacted:
        ({ compaction }): Fold =>
        (m) =>
          patchSession(m, { lastCompaction: compaction }),
      // A reply for a Turn older than the latest is already stale.
      SessionReplySuggested:
        ({ reply }): Fold =>
        (m) =>
          (m.turns.at(-1)?.turn.id ?? reply.turnId) === reply.turnId
            ? patchSession(m, { suggestedReply: reply })
            : m,
      SessionChildStopChanged:
        ({ pending }): Fold =>
        (m) =>
          m.session?.subagent === undefined
            ? m
            : patchSession(m, { subagent: { ...m.session.subagent, stopPending: pending } }),
      SessionBackgroundTasksChanged:
        ({ tasks, reportsPending }): Fold =>
        (m) =>
          patchSession(m, { backgroundTasks: tasks, backgroundReportsPending: reportsPending }),
      TurnStarted:
        ({ turn }): Fold =>
        (m) =>
          patchSession(upsertTurn(m, turn), {
            turnCount: Math.max(m.session?.turnCount ?? 0, turn.index + 1),
            // The Suggested Reply stays only for the Turn it follows.
            suggestedReply:
              m.session?.suggestedReply?.turnId === turn.id ? m.session.suggestedReply : null,
          }),
      TurnEnded:
        ({ turn }): Fold =>
        (m) =>
          updateTurn(upsertTurn(m, turn), turn.id, (view) => ({ ...view, live: noLive })),
      InterruptRequested:
        ({ turnId, requestedAt }): Fold =>
        (m) =>
          updateTurn(m, turnId, (view) => ({
            ...view,
            interrupt: { ...turnInterrupt(view), requestedAt },
          })),
      InterruptUnconfirmed:
        ({ turnId, at }): Fold =>
        (m) =>
          updateTurn(m, turnId, (view) => ({
            ...view,
            interrupt: { ...turnInterrupt(view), unconfirmedAt: at },
          })),
      TurnItemCompleted:
        ({ turnId, item, subagentId }): Fold =>
        (m) =>
          // A Subagent's own items belong to it, never to the Turn.
          subagentId === null
            ? updateTurn(m, turnId, (view) => completeItem(view, item))
            : updateSubagent(m, turnId, subagentId, (view) => completeItem(view, item)),
      SubagentStarted:
        ({ subagent }): Fold =>
        (m) =>
          upsertSubagent(m, subagent),
      SubagentEnded:
        ({ subagent }): Fold =>
        (m) =>
          updateSubagent(upsertSubagent(m, subagent), subagent.turnId, subagent.id, (view) => ({
            ...view,
            live: noLive,
          })),
      CheckpointRecorded: () => same,
      ApprovalRequested:
        ({ request }): Fold =>
        (m) => ({
          ...m,
          pendingApprovals: [
            ...m.pendingApprovals.filter((r) => !matchesRequest(r, request.sessionId, request.id)),
            request,
          ],
        }),
      ApprovalResolved:
        ({ sessionId, requestId, decision, resolvedBy }): Fold =>
        (m) =>
          settle(m, sessionId, requestId, {
            secret: secretOutcomeOf(decision),
            write: writeOutcomeOf(decision, resolvedBy),
          }),
      ApprovalWithdrawn:
        ({ sessionId, requestId, withdrawnBy, reason }): Fold =>
        (m) =>
          settle(m, sessionId, requestId, {
            secret: "ended",
            write: { kind: "expired", by: withdrawnBy, reason },
          }),
    })
  );

const applyEnvelope = (model: SessionModel, envelope: EventEnvelope): SessionModel => {
  if (envelope.sequence <= model.sequence) return model;

  const folded = fold(envelope.event)(model);
  const before = model.comments ?? [];
  const comments = foldComments(before, envelope);
  const waiting = model.queuedTurns ?? [];
  const queuedTurns = foldQueue(waiting, envelope);

  const had = model.asides ?? [];
  const asides = foldAsides(had, envelope.event);

  const sequenced: SessionModel = { ...folded, sequence: envelope.sequence };
  const next = asides === had ? sequenced : { ...sequenced, asides };

  if (comments !== before) return { ...next, comments, queuedTurns };

  return queuedTurns === waiting ? next : { ...next, queuedTurns };
};

const liveOf = (view: Holder, itemId: string): LiveItem =>
  view.live.get(itemId) ?? { item: null, text: "", output: "", outputNewlines: 0 };

const withLive = <H extends Holder>(view: H, itemId: string, live: LiveItem): H => {
  // A delta can trail its item's completion by a frame; never resurrect it.
  if (view.items.some((i) => i.id === itemId)) return view;

  return { ...view, live: new Map(view.live).set(itemId, live) };
};

/** Applies a change to the Turn, or to its Subagent when the item is the Subagent's own. */
const onHolder = (
  model: SessionModel,
  turnId: string,
  subagentId: string | null,
  change: <H extends Holder>(holder: H) => H
): SessionModel =>
  subagentId === null
    ? updateTurn(model, turnId, (view) => change(view))
    : updateSubagent(model, turnId, subagentId, (view) => change(view));

/** A Snapshot replaces the model but stays in the feed's epoch. */
const keepEpoch = (was: SessionModel, next: SessionModel): SessionModel => {
  if (was.feedEpoch === undefined) return next;

  return { ...next, feedEpoch: was.feedEpoch };
};

export const applySessionItem = (model: SessionModel, item: SessionStreamItem): SessionModel =>
  Match.value(item).pipe(
    Match.tagsExhaustive({
      Snapshot: (snapshot): SessionModel =>
        keepEpoch(model, {
          sequence: snapshot.sequence,
          synchronized: false,
          session: snapshot.session,
          turns: snapshot.turns.map(turnViewOf),
          pendingApprovals: snapshot.pendingApprovals,
          // A resync keeps the cards of secrets and writes settled since this feed opened.
          settledSecrets: model.settledSecrets ?? [],
          settledWrites: model.settledWrites ?? [],
          comments: snapshot.comments,
          queuedTurns: snapshot.queuedTurns,
          asides: snapshot.asides,
        }),
      Event: ({ envelope }) => applyEnvelope(model, envelope),
      SessionAttention: () => model,
      Delta: ({ turnId, itemId, field, text, subagentId, offset }) =>
        onHolder(model, turnId, subagentId, (view) => {
          const live = liveOf(view, itemId);

          return withLive(
            view,
            itemId,
            field === "output"
              ? withOutput(live, text)
              : { ...live, text: applyLiveDelta(live.text, offset, text) }
          );
        }),
      ItemProgress: ({ turnId, item: progress, subagentId }) =>
        onHolder(model, turnId, subagentId, (view) =>
          withLive(view, progress.id, { ...liveOf(view, progress.id), item: progress })
        ),
      AsideDelta: (delta): SessionModel => {
        const had = model.asides ?? [];
        const asides = withAsideDelta(had, delta);

        return asides === had ? model : { ...model, asides };
      },
      Synchronized: (): SessionModel => ({ ...model, synchronized: true }),
    })
  );

/**
 * A new feed epoch: what it shows stays, but nothing reads as current until this epoch's own
 * `Synchronized` arrives (its feed reopened, or its Host left `connected`).
 */
export const resetFeed = (model: SessionModel): SessionModel => ({
  ...model,
  synchronized: false,
  feedEpoch: (model.feedEpoch ?? 0) + 1,
});

/**
 * A page of older Turns (`session.turns`) merged in: Turns the model doesn't have yet,
 * their items placed by start. Turns already there keep what the feed gave them.
 */
export const withOlderTurns = (model: SessionModel, page: TurnPage): SessionModel => {
  const known = new Set(model.turns.map((t) => t.turn.id));

  const older = page.turns
    .filter((detail) => !known.has(detail.turn.id))
    .map((detail) => turnViewOf(detail));

  if (older.length === 0) return model;

  return {
    ...model,
    turns: [...older, ...model.turns].sort((a, b) => a.turn.index - b.turn.index),
  };
};

export const applySessionItems = (model: SessionModel, items: ReadonlyArray<SessionStreamItem>) =>
  items.reduce(applySessionItem, model);
