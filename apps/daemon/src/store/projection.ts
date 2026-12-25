/**
 * The SQL side of the store: JSON codecs for what it persists, the `events`
 * row of an envelope, the projection tables an envelope changes, and loading
 * the read model back from those tables on start.
 */
import {
  AgentSession,
  ApprovalRequest,
  CommandId,
  CommandRejected,
  Comment,
  type CommentId,
  ConstellationRejected,
  type ConstellationId,
  DomainEvent,
  EventEnvelope,
  NotFound,
  NotGranted,
  QueuedTurn,
  RequestId,
  ReviewCheckout,
  Sequence,
  type SessionId,
  Subagent,
  Turn,
  type TurnId,
  TurnItem,
  VulnerabilityRefused,
  Workspace,
  type WorkspaceId,
  Worktree,
} from "@polaris/protocol";
import { Array as Arr, Effect, Predicate, Schema } from "effect";
import type { SqlClient, SqlError } from "effect/sql";
import { emptyResources, foldResources } from "../resources/model.ts";
import { asideEventRows, withLoggedAsides } from "./asides.ts";
import { commentsOf } from "./comments.ts";
import { queueOf } from "./queuedTurns.ts";
import { constellationOf } from "./constellation.ts";
import { foldLeadTurn, project } from "./model.ts";
import { dropSettledQuestions } from "./navigatorWatch.ts";
import { withoutConstellationsOf } from "./removal.ts";
import { replyText } from "./userTurns.ts";
import { storeError } from "./errors.ts";
import { projectReviewEvent } from "./review.ts";
import { json } from "./json.ts";
import type { VulnerabilityBooks, VulnerabilityEvent } from "./vulnerabilities.ts";
import { eachScheduleEvent, type ScheduleEvent } from "../schedules/eventTags.ts";
import { loadScheduleBook, writeScheduleRow } from "../schedules/rows.ts";
import {
  loadVulnerabilityBooks,
  loadWorktreeGenerations,
  purgeVulnerabilityRows,
  writeVulnerabilityRows,
} from "./vulnerabilityRows.ts";
import { EventJson } from "./eventJson.ts";
import {
  confirmForegroundReports,
  queueSubagentReport,
  receiptSubagentReports,
  releaseForegroundReports,
  retireSubagentReports,
} from "./subagentReports.ts";
import {
  emptyModel,
  RECENT_TURNS,
  type ReadModel,
  type SessionRecord,
  sessionOf,
} from "./model.ts";

// ── Codecs ──────────────────────────────────────────────────────────────────

export { EventJson };

export const WorkspaceJson = json(Workspace);

export const WorktreeJson = json(Worktree);

export const SessionJson = json(AgentSession);

export const TurnJson = json(Turn);

export const TurnItemJson = json(TurnItem);

export const ApprovalJson = json(ApprovalRequest);

export const SubagentJson = json(Subagent);

export const ReviewCheckoutJson = json(ReviewCheckout);

export const CommentJson = json(Comment);

export const QueueJson = json(Schema.Array(QueuedTurn));

export const RejectionJson = json(
  Schema.Union([CommandRejected, NotFound, NotGranted, ConstellationRejected, VulnerabilityRefused])
);

export { storeError };

// ── Events ──────────────────────────────────────────────────────────────────

export interface EventRow {
  readonly sequence: number;
  readonly occurred_at: string;
  readonly command_id: string | null;
  readonly payload: string;
}

export const decodeEventRow = (row: EventRow): EventEnvelope =>
  new EventEnvelope({
    sequence: Sequence.make(row.sequence),
    occurredAt: row.occurred_at,
    commandId: row.command_id === null ? null : CommandId.make(row.command_id),
    event: EventJson.decode(row.payload),
  });

export const writeEvent = (sql: SqlClient.SqlClient, envelope: EventEnvelope) => {
  const sessionId = sessionOf(envelope.event);

  return sql`INSERT INTO events ${sql.insert({
    sequence: envelope.sequence,
    stream_kind: sessionId === null ? "host" : "session",
    session_id: sessionId,
    constellation_id: constellationOf(envelope.event),
    event_type: envelope.event._tag,
    command_id: envelope.commandId,
    occurred_at: envelope.occurredAt,
    payload: EventJson.encode(envelope.event),
  })}`;
};

// ── Projections ─────────────────────────────────────────────────────────────

type SqlWrite = Effect.Effect<unknown, SqlError.SqlError>;

/** An envelope being projected, the model before and after it, and the database. */
interface Projecting {
  readonly sql: SqlClient.SqlClient;
  readonly before: ReadModel;
  readonly after: ReadModel;
  readonly envelope: EventEnvelope;
}

type Projection = (target: Projecting) => SqlWrite;

/** The session-keyed tables a removed Workspace's sessions leave, children before `sessions`. */
const SESSION_TABLES = [
  "turn_items",
  "turns",
  "pending_approvals",
  "subagents",
  "subagent_reports",
  "session_reads",
  "session_drafts",
  "origin_fingerprints",
  "origin_turns",
  "comments",
  "queued_turns",
] as const;

/** `WorkspaceRemoved`: every projection row of the Workspace and its sessions (`removal.ts`). */
const purgeWorkspaceRows = (sql: SqlClient.SqlClient, workspaceId: WorkspaceId) =>
  Effect.all(
    [
      ...SESSION_TABLES.map(
        (table) =>
          sql`DELETE FROM ${sql(table)} WHERE session_id IN (SELECT id FROM sessions WHERE workspace_id = ${workspaceId})`
      ),
      sql`DELETE FROM sessions WHERE workspace_id = ${workspaceId}`,
      sql`DELETE FROM worktrees WHERE workspace_id = ${workspaceId}`,
      sql`DELETE FROM workspaces WHERE id = ${workspaceId}`,
      ...purgeVulnerabilityRows(sql, workspaceId),
    ],
    { discard: true }
  );

const upsertSession = (sql: SqlClient.SqlClient, record: SessionRecord | undefined) =>
  record === undefined
    ? Effect.void
    : sql`INSERT OR REPLACE INTO sessions ${sql.insert({
        id: record.session.id,
        workspace_id: record.session.workspaceId,
        state: record.session.state,
        title_locked: record.titleLocked ? 1 : 0,
        unseen_since: record.unseenSince ?? null,
        data: SessionJson.encode(record.session),
      })}`;

const upsertTurn = (sql: SqlClient.SqlClient, turn: Turn | undefined) =>
  turn === undefined
    ? Effect.void
    : sql`INSERT OR REPLACE INTO turns ${sql.insert({
        id: turn.id,
        session_id: turn.sessionId,
        turn_index: turn.index,
        status: turn.status,
        data: TurnJson.encode(turn),
      })}`;

/** The fold left what the `sessions` row holds as it was (a Turn item never changes it). */
const sameSessionRow = (before: SessionRecord | undefined, after: SessionRecord | undefined) =>
  before !== undefined &&
  after !== undefined &&
  before.session === after.session &&
  before.titleLocked === after.titleLocked &&
  before.unseenSince === after.unseenSince;

/** A session event rewrites its session's row when the fold changed it; `also` is what else it changes. */
const sessionRow =
  (sessionId: SessionId, also?: (target: Projecting) => SqlWrite): Projection =>
  (target) => {
    const record = target.after.sessions.get(sessionId);

    const session = sameSessionRow(target.before.sessions.get(sessionId), record)
      ? Effect.void
      : upsertSession(target.sql, record);

    return also === undefined ? session : Effect.all([session, also(target)]);
  };

const setWorkspace = ({ sql }: Projecting, workspace: Workspace) =>
  sql`INSERT OR REPLACE INTO workspaces ${sql.insert({
    id: workspace.id,
    path: workspace.path,
    data: WorkspaceJson.encode(workspace),
  })}`;

const turnIn = (model: ReadModel, sessionId: SessionId, turnId: TurnId) =>
  model.sessions.get(sessionId)?.turns.find((t) => t.id === turnId);

/** The Turn as the fold keeps it, with its derived user-Turn number and reply preview. */
const turnRow = (turn: Turn) =>
  sessionRow(turn.sessionId, ({ sql, after }) =>
    upsertTurn(sql, turnIn(after, turn.sessionId, turn.id) ?? turn)
  );

const withdrawnRequest = (event: {
  readonly sessionId: SessionId;
  readonly requestId: RequestId;
}) =>
  sessionRow(
    event.sessionId,
    ({ sql }) =>
      sql`DELETE FROM pending_approvals WHERE session_id = ${event.sessionId} AND request_id = ${event.requestId}`
  );

const subagentRow = (subagent: Subagent) =>
  sessionRow(
    subagent.sessionId,
    ({ sql }) =>
      sql`INSERT OR REPLACE INTO subagents ${sql.insert({
        id: subagent.id,
        session_id: subagent.sessionId,
        turn_id: subagent.turnId,
        status: subagent.status,
        data: SubagentJson.encode(subagent),
      })}`
  );

/**
 * The Comments `ids` of `sessionId` as the fold left them; `added` keeps their order on load. An
 * id is its session's own (V-424): one another session's row already uses gets a random row key.
 */
const commentRows =
  (sessionId: SessionId, ids: ReadonlyArray<CommentId>): Projection =>
  ({ sql, after, envelope }) => {
    const record = after.sessions.get(sessionId);

    const comments =
      record === undefined ? [] : ids.flatMap((id) => commentsOf(record).get(id) ?? []);

    return Effect.forEach(
      comments,
      (comment) => {
        const data = CommentJson.encode(comment);
        const own = sql`session_id = ${sessionId} AND json_extract(data, '$.id') = ${comment.id}`;

        return Effect.andThen(
          sql`UPDATE comments SET data = ${data} WHERE ${own}`,
          sql`INSERT INTO comments (id, session_id, added, data)
            SELECT
              CASE WHEN EXISTS (SELECT 1 FROM comments WHERE id = ${comment.id})
                THEN lower(hex(randomblob(16))) ELSE ${comment.id} END,
              ${sessionId}, ${envelope.sequence}, ${data}
            WHERE NOT EXISTS (SELECT 1 FROM comments WHERE ${own})`
        );
      },
      { discard: true }
    );
  };

/** The session's queue as the fold left it: one row, gone when the queue is empty. */
const queueRow =
  (sessionId: SessionId): Projection =>
  ({ sql, after }) => {
    const record = after.sessions.get(sessionId);
    const queue = record === undefined ? [] : queueOf(record);

    return queue.length === 0
      ? sql`DELETE FROM queued_turns WHERE session_id = ${sessionId}`
      : sql`INSERT INTO queued_turns ${sql.insert({
          session_id: sessionId,
          data: QueueJson.encode(queue),
        })} ON CONFLICT (session_id) DO UPDATE SET data = excluded.data`;
  };

/** A Turn that started out of the queue leaves its row; any other Turn writes nothing here. */
const leftQueueRow =
  (turn: Turn): Projection =>
  (target) => {
    const before = target.before.sessions.get(turn.sessionId);

    return before !== undefined && queueOf(before).some((queued) => queued.id === turn.id)
      ? queueRow(turn.sessionId)(target)
      : Effect.void;
  };

const commentRow = (event: { readonly sessionId: SessionId; readonly commentId: CommentId }) =>
  commentRows(event.sessionId, [event.commentId]);

const checkoutRow =
  (checkout: ReviewCheckout): Projection =>
  ({ sql }) =>
    sql`INSERT OR REPLACE INTO review_checkouts ${sql.insert({
      id: checkout.id,
      workspace_id: checkout.workspaceId,
      data: ReviewCheckoutJson.encode(checkout),
    })}`;

const reviewRow =
  (event: DomainEvent): Projection =>
  ({ sql, envelope }) =>
    projectReviewEvent(sql, event, envelope.sequence, envelope.occurredAt);

const NO_BOOKS: VulnerabilityBooks = new Map();

const vulnerabilityRows =
  (event: VulnerabilityEvent): Projection =>
  ({ sql, before, after }) =>
    writeVulnerabilityRows(
      sql,
      { before: before.vulnerabilities ?? NO_BOOKS, after: after.vulnerabilities ?? NO_BOOKS },
      event
    );

const projectionOf: (event: DomainEvent) => Projection = DomainEvent.match<Projection>({
  // Graph and lease events persist in the log; they do not change session tables.
  ConstellationStarted: () => () => Effect.void,
  ConstellationStateChanged: () => () => Effect.void,
  LeadChanged: () => () => Effect.void,
  LeadTargetChanged: () => () => Effect.void,
  LeadHandoverRequested: () => () => Effect.void,
  LeadHandoverCancelled: () => () => Effect.void,
  AttemptInterrupted: () => () => Effect.void,
  AttemptStale: () => () => Effect.void,
  AttemptFresh: () => () => Effect.void,
  WorkerInputDelivered: () => () => Effect.void,
  TaskDeclared: () => () => Effect.void,
  TaskEdited: () => () => Effect.void,
  TaskCanceled: () => () => Effect.void,
  TaskProposed: () => () => Effect.void,
  ProposalAccepted: () => () => Effect.void,
  ProposalDeclined: () => () => Effect.void,
  AttemptStarted: () => () => Effect.void,
  AttemptProgressed: () => () => Effect.void,
  ClaimApproved: () => () => Effect.void,
  ClaimHandedUp: () => () => Effect.void,
  AttemptBlocked: () => () => Effect.void,
  AttemptUnblocked: () => () => Effect.void,
  AttemptNudged: () => () => Effect.void,
  AttemptClaimed: () => () => Effect.void,
  AttemptAccepted: () => () => Effect.void,
  AttemptRejected: () => () => Effect.void,
  AttemptSettled: () => () => Effect.void,
  GatePromoted: () => () => Effect.void,
  NotificationQueued: () => () => Effect.void,
  LeadNotified: () => () => Effect.void,
  OperatorMessageSent: () => () => Effect.void,
  OperatorMessageHeld: () => () => Effect.void,
  OperatorMessageRouted: () => () => Effect.void,
  OperatorMessageResolved: () => () => Effect.void,
  PeerMessage: () => () => Effect.void,
  LogbookNoted: () => () => Effect.void,
  InspectionStarted: () => () => Effect.void,
  InspectionRecorded: () => () => Effect.void,
  InspectionEnded: () => () => Effect.void,
  NavigatorAttached: () => () => Effect.void,
  NavigatorReleased: () => () => Effect.void,
  NavigatorWatched: () => () => Effect.void,
  LeadProseChecked: () => () => Effect.void,
  QuestionEscalated: () => () => Effect.void,
  AttemptRecoveryContinued: () => () => Effect.void,
  LoopChecked: () => () => Effect.void,
  LoopCheckStarted: () => () => Effect.void,
  LoopCheckSpawned: () => () => Effect.void,
  LoopCheckSettled: () => () => Effect.void,
  LoopRoundStarted: () => () => Effect.void,
  LoopExited: () => () => Effect.void,
  LoopStopped: () => () => Effect.void,
  LoopCapRaised: () => () => Effect.void,
  LoopTightened: () => () => Effect.void,
  LoopRecheckRequested: () => () => Effect.void,
  LoopEnded: () => () => Effect.void,
  LoopHandedUp: () => () => Effect.void,
  ResourceDeclared: () => () => Effect.void,
  ResourceRemoved: () => () => Effect.void,
  ResourceLeaseCanceled: () => () => Effect.void,
  ResourceLeaseQueued: () => () => Effect.void,
  ResourceLeased: () => () => Effect.void,
  ResourceReleased: () => () => Effect.void,

  WorkspaceRegistered: (event) => (target) => setWorkspace(target, event.workspace),
  WorkspaceUpdated: (event) => (target) => setWorkspace(target, event.workspace),
  WorkspaceRemoved:
    ({ workspaceId }) =>
    ({ sql }) =>
      purgeWorkspaceRows(sql, workspaceId),
  WorktreeDetected:
    ({ worktree }) =>
    ({ sql }) =>
      sql`INSERT OR REPLACE INTO worktrees ${sql.insert({
        id: worktree.id,
        workspace_id: worktree.workspaceId,
        data: WorktreeJson.encode(worktree),
      })}`,
  WorktreeRemoved:
    ({ worktreeId }) =>
    ({ sql }) =>
      sql`DELETE FROM worktrees WHERE id = ${worktreeId}`,
  SessionCreated: (event) => sessionRow(event.session.id),
  SessionGrantRemembered: (event) =>
    event.scope === "session"
      ? sessionRow(event.sessionId)
      : (target) => {
          const workspace = target.after.workspaces.get(event.workspaceId);

          return workspace === undefined ? Effect.void : setWorkspace(target, workspace);
        },
  SessionStartLimitChanged: (event) => sessionRow(event.sessionId),
  HostSessionStartLimitChanged: () => () => Effect.void,
  DataAccessRevoked: () => () => Effect.void,
  SessionStateChanged: ({ sessionId, state }) =>
    sessionRow(sessionId, ({ sql }) =>
      state === "archived" ? retireSubagentReports(sql, sessionId) : Effect.void
    ),
  SessionRenamed: (event) => sessionRow(event.sessionId),
  SessionPinned: (event) => sessionRow(event.sessionId),
  SessionSeenChanged: (event) => sessionRow(event.sessionId),
  SessionResumeAtResetChanged: (event) => sessionRow(event.sessionId),
  SessionCursorUpdated: (event) => sessionRow(event.sessionId),
  SessionPermissionModeChanged: (event) => sessionRow(event.sessionId),
  SessionModelChanged: (event) => sessionRow(event.sessionId),
  SessionSetupChanged: (event) => sessionRow(event.sessionId),
  SessionContextUsed: (event) => sessionRow(event.sessionId),
  SessionCompacted: (event) => sessionRow(event.sessionId),
  SessionReplySuggested: (event) => sessionRow(event.sessionId),
  SessionChildStopChanged: (event) => sessionRow(event.sessionId),
  SessionBackgroundTasksChanged: (event) => sessionRow(event.sessionId),
  SessionNotified: () => () => Effect.void,
  SessionBackgroundCommandFailed: () => () => Effect.void,
  AsideAsked: () => () => Effect.void,
  AsideAnswered: () => () => Effect.void,
  AsideFailed: () => () => Effect.void,
  AsideStopped: () => () => Effect.void,
  AsideCleared: () => () => Effect.void,
  TurnStarted:
    ({ turn }) =>
    (target) =>
      Effect.all([
        turnRow(turn)(target),
        turn.commentIds === undefined
          ? Effect.void
          : commentRows(turn.sessionId, turn.commentIds)(target),
        leftQueueRow(turn)(target),
        receiptSubagentReports(target.sql, turn),
      ]),
  TurnEnded:
    ({ turn }) =>
    (target) => {
      const link = target.after.sessions.get(turn.sessionId)?.session.subagent;

      const parent =
        link === undefined ? undefined : target.after.sessions.get(link.parentSessionId);

      const write = turnRow(turn)(target).pipe(
        Effect.andThen(releaseForegroundReports(target.sql, turn))
      );

      return parent === undefined || parent.session.state === "archived"
        ? write
        : write.pipe(
            Effect.andThen(
              queueSubagentReport(target.sql, turn, parent.session.id, target.envelope.sequence)
            )
          );
    },
  InterruptRequested: (event) =>
    sessionRow(event.sessionId, ({ sql, after }) =>
      upsertTurn(sql, turnIn(after, event.sessionId, event.turnId))
    ),
  InterruptUnconfirmed: (event) =>
    sessionRow(event.sessionId, ({ sql, after }) =>
      upsertTurn(sql, turnIn(after, event.sessionId, event.turnId))
    ),
  CheckpointRecorded: (event) =>
    sessionRow(event.sessionId, ({ sql, after }) =>
      upsertTurn(sql, turnIn(after, event.sessionId, event.turnId))
    ),
  TurnItemCompleted: (event) =>
    sessionRow(event.sessionId, ({ sql, envelope, after }) => {
      const item = sql`INSERT INTO turn_items ${sql.insert({
        sequence: envelope.sequence,
        session_id: event.sessionId,
        turn_id: event.turnId,
        item_id: event.item.id,
        subagent_id: event.subagentId,
        data: TurnItemJson.encode(event.item),
      })}`;

      // A reply sets its Turn's preview (`recordReply` in model.ts).
      return replyText(event) === null
        ? item.pipe(Effect.andThen(confirmForegroundReports(sql, event)))
        : Effect.all([item, upsertTurn(sql, turnIn(after, event.sessionId, event.turnId))]);
    }),
  ApprovalRequested: ({ request }) =>
    sessionRow(
      request.sessionId,
      ({ sql }) =>
        sql`INSERT OR REPLACE INTO pending_approvals ${sql.insert({
          session_id: request.sessionId,
          request_id: request.id,
          data: ApprovalJson.encode(request),
        })}`
    ),
  ApprovalResolved: withdrawnRequest,
  ApprovalWithdrawn: withdrawnRequest,
  SubagentStarted: ({ subagent }) => subagentRow(subagent),
  SubagentEnded: ({ subagent }) => subagentRow(subagent),
  TurnsAccepted: (event) => sessionRow(event.sessionId),
  TurnsReverted: (event) => sessionRow(event.sessionId),
  SessionPullRequestLinked: (event) => sessionRow(event.sessionId),
  ReviewCheckoutOpened: ({ checkout }) => checkoutRow(checkout),
  ReviewCheckoutChanged: ({ checkout }) => checkoutRow(checkout),
  ReviewCheckoutRemoved:
    ({ checkoutId }) =>
    ({ sql }) =>
      sql`DELETE FROM review_checkouts WHERE id = ${checkoutId}`,
  RiskSummaryStarted: reviewRow,
  RiskSummaryLayerChanged: reviewRow,
  RiskFindingsRecorded: reviewRow,
  RiskFindingLinked: reviewRow,
  RiskFindingResolved: reviewRow,
  RiskSummaryEnded: reviewRow,
  VerdictRecorded: reviewRow,
  CommentAdded: ({ comment }) => commentRows(comment.sessionId, [comment.id]),
  CommentEdited: commentRow,
  CommentResolved: commentRow,
  CommentReopened: commentRow,
  CommentOutdated: commentRow,
  TurnQueued: ({ turn }) => queueRow(turn.sessionId),
  QueuedTurnEdited: (event) => queueRow(event.sessionId),
  QueuedTurnCancelled: (event) => queueRow(event.sessionId),
  SweepStarted: vulnerabilityRows,
  SweepFinished: vulnerabilityRows,
  VulnerabilityRecorded: vulnerabilityRows,
  VulnerabilityFound: vulnerabilityRows,
  VulnerabilityUpdated: vulnerabilityRows,
  VulnerabilityDismissalProposed: vulnerabilityRows,
  VulnerabilityDismissed: vulnerabilityRows,
  VulnerabilityReopened: vulnerabilityRows,
  VulnerabilityFixed: vulnerabilityRows,
  VulnerabilitiesMerged: vulnerabilityRows,
  ...eachScheduleEvent<(event: ScheduleEvent) => Projection>(
    (event) =>
      ({ sql, after }) =>
        writeScheduleRow(sql, event, after.schedules)
  ),
});

/** Persist what `envelope` changed between the read model `before` it and `after` it. */
export const writeProjection = (
  sql: SqlClient.SqlClient,
  models: { readonly before: ReadModel; readonly after: ReadModel },
  envelope: EventEnvelope
): SqlWrite => projectionOf(envelope.event)({ sql, ...models, envelope });

// ── Loading ─────────────────────────────────────────────────────────────────

const byId = <A extends { readonly id: K }, K>(items: ReadonlyArray<A>) =>
  new Map(items.map((item) => [item.id, item]));

/** A Constellation event, or a removal that drops the removed Workspace's Constellations. */
const foldGraphRow = (model: ReadModel, envelope: EventEnvelope): ReadModel => {
  const { event } = envelope;

  if (DomainEvent.guards.WorkspaceRemoved(event))
    return {
      ...model,
      constellations: withoutConstellationsOf(model.constellations, event.workspaceId),
    };

  // The Sessions themselves are already loaded: only replay their effect on the Navigator.
  return DomainEvent.guards.TurnEnded(event) || DomainEvent.guards.TurnStarted(event)
    ? foldLeadTurn(model, event, envelope.sequence)
    : project(model, envelope);
};

/** Every Resource event in the log, through `events_type` (migration 0008). */
export const resourceEventRows = (sql: SqlClient.SqlClient) => sql<EventRow>`
  SELECT sequence, occurred_at, command_id, payload FROM events
  WHERE event_type IN ('ResourceDeclared', 'ResourceRemoved', 'ResourceLeaseCanceled',
    'ResourceLeaseQueued', 'ResourceLeased', 'ResourceReleased') ORDER BY sequence`;

// The WHERE must stay the partial index `events_graph`'s own, or SQLite scans the log.
export const graphEventRows = (sql: SqlClient.SqlClient) =>
  sql<EventRow>`SELECT sequence, occurred_at, command_id, payload FROM events WHERE constellation_id IS NOT NULL OR event_type = 'WorkspaceRemoved' ORDER BY sequence`;

const outstandingNavigators = (graph: ReadonlyArray<EventEnvelope>) => {
  const pending = new Map<ConstellationId, "attached" | "final">();

  for (const { event } of graph) {
    if (DomainEvent.guards.NavigatorAttached(event)) pending.set(event.constellationId, "attached");
    else if (DomainEvent.guards.NavigatorReleased(event)) {
      if (event.finalWatch === true) pending.set(event.constellationId, "final");
      else pending.delete(event.constellationId);
    } else if (
      DomainEvent.guards.NavigatorWatched(event) &&
      !event.steered &&
      event.more !== true &&
      pending.get(event.constellationId) === "final"
    )
      pending.delete(event.constellationId);
  }

  return pending;
};

/** Merge only outstanding Navigators' Lead Turn ends into graph replay. */
const navigatorLeadTurnRows = (sql: SqlClient.SqlClient, graph: ReadonlyArray<EventEnvelope>) => {
  const navigated = outstandingNavigators(graph);

  if (navigated.size === 0) return Effect.succeed([]);

  const leads = new Set(
    graph.flatMap(({ event }) => {
      if (DomainEvent.guards.ConstellationStarted(event) && navigated.has(event.constellationId))
        return [event.constellation.leadSessionId];

      return DomainEvent.guards.LeadChanged(event) && navigated.has(event.constellationId)
        ? [event.to]
        : [];
    })
  );

  return Effect.forEach(
    Arr.chunksOf([...leads], 500),
    (ids) => sql<EventRow>`
    SELECT sequence, occurred_at, command_id, payload FROM events INDEXED BY events_session
    WHERE session_id IN ${sql.in(ids)} AND event_type IN ('TurnStarted', 'TurnEnded')`
  ).pipe(Effect.map((chunks) => chunks.flat().map(decodeEventRow)));
};

/** The latest `WorktreeDetected` of a Worktree, newest first through `events_type`. */
export const worktreeDetectedRows = (
  sql: SqlClient.SqlClient,
  worktreeId: Worktree["id"],
  before: number = Number.MAX_SAFE_INTEGER
) => sql<{
  payload: string;
}>`
  SELECT payload FROM events
  WHERE event_type = 'WorktreeDetected'
    AND json_extract(payload, '$.worktree.id') = ${worktreeId}
    AND sequence < ${before}
  ORDER BY sequence DESC LIMIT 1`;

export const loadModel = (sql: SqlClient.SqlClient) =>
  Effect.gen(function* () {
    const [max] = yield* sql<{
      sequence: number | null;
    }>`SELECT MAX(sequence) AS sequence FROM events`;

    const workspaces = yield* sql<{ data: string }>`SELECT data FROM workspaces`;
    const worktrees = yield* sql<{ data: string }>`SELECT data FROM worktrees`;

    const sessions = yield* sql<{
      data: string;
      title_locked: number;
      unseen_since: string | null;
      reset_seat: string | null;
    }>`
      SELECT s.data, s.title_locked, s.unseen_since, CASE WHEN s.state = 'limited' THEN (
        SELECT json_extract(e.payload, '$.resetSeat') FROM events e
        WHERE e.session_id = s.id AND e.event_type = 'SessionStateChanged'
        ORDER BY e.sequence DESC LIMIT 1
      ) END AS reset_seat FROM sessions s`;

    // Only the most recent Turns of each session stay in memory (see RECENT_TURNS).
    const turns = yield* sql<{ data: string }>`
      SELECT data FROM (
        SELECT data, session_id, turn_index,
          ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY turn_index DESC) AS recency
        FROM turns
      ) WHERE recency <= ${RECENT_TURNS}
      ORDER BY session_id, turn_index`;

    const pending = yield* sql<{ data: string }>`SELECT data FROM pending_approvals`;
    const checkouts = yield* sql<{ data: string }>`SELECT data FROM review_checkouts`;

    const working = yield* sql<{
      data: string;
    }>`SELECT data FROM subagents WHERE status = 'working'`;

    const commentRowsLoaded = yield* sql<{
      data: string;
    }>`SELECT data FROM comments ORDER BY session_id, added`;

    const queueRowsLoaded = yield* sql<{
      session_id: string;
      data: string;
    }>`SELECT session_id, data FROM queued_turns`;

    const queueBySession = new Map(
      queueRowsLoaded.map((row) => [row.session_id, QueueJson.decode(row.data)])
    );

    const turnsBySession = new Map<string, Array<Turn>>();

    for (const row of turns) {
      const turn = TurnJson.decode(row.data);
      const list = turnsBySession.get(turn.sessionId) ?? [];
      list.push(turn);
      turnsBySession.set(turn.sessionId, list);
    }

    const pendingBySession = new Map<string, Map<RequestId, ApprovalRequest>>();

    for (const row of pending) {
      const request = ApprovalJson.decode(row.data);
      const map = pendingBySession.get(request.sessionId) ?? new Map<RequestId, ApprovalRequest>();
      map.set(request.id, request);
      pendingBySession.set(request.sessionId, map);
    }

    const subagentsBySession = new Map<string, Map<Subagent["id"], Subagent>>();

    for (const row of working) {
      const subagent = SubagentJson.decode(row.data);
      const map = subagentsBySession.get(subagent.sessionId) ?? new Map<Subagent["id"], Subagent>();
      map.set(subagent.id, subagent);
      subagentsBySession.set(subagent.sessionId, map);
    }

    const commentsBySession = new Map<string, Map<CommentId, Comment>>();

    for (const row of commentRowsLoaded) {
      const comment = CommentJson.decode(row.data);
      const map = commentsBySession.get(comment.sessionId) ?? new Map<CommentId, Comment>();
      map.set(comment.id, comment);
      commentsBySession.set(comment.sessionId, map);
    }

    const records = sessions.map((row): SessionRecord => {
      const session = SessionJson.decode(row.data);

      return {
        session,
        limitResetSeat: row.reset_seat,
        titleLocked: row.title_locked === 1,
        unseenSince: row.unseen_since ?? undefined,
        turns: turnsBySession.get(session.id) ?? [],
        pending: pendingBySession.get(session.id) ?? new Map(),
        subagents: subagentsBySession.get(session.id) ?? new Map(),
        comments: commentsBySession.get(session.id) ?? new Map(),
        queue: queueBySession.get(session.id) ?? [],
      };
    });

    const limitRows = yield* sql<{
      payload: string;
    }>`SELECT payload FROM events WHERE event_type = 'HostSessionStartLimitChanged' ORDER BY sequence DESC LIMIT 1`;

    const limitEvent =
      limitRows[0] === undefined ? undefined : EventJson.decode(limitRows[0].payload);

    const resourceRows = yield* resourceEventRows(sql);

    let model: ReadModel = {
      ...emptyModel,
      sequence: max?.sequence ?? 0,
      hostResources: foldResources(
        emptyResources(),
        resourceRows.map((row) => decodeEventRow(row))
      ),
      workspaces: byId(workspaces.map((row) => WorkspaceJson.decode(row.data))),
      worktrees: byId(worktrees.map((row) => WorktreeJson.decode(row.data))),
      sessions: new Map(records.map((record) => [record.session.id, record])),
      reviewCheckouts: byId(checkouts.map((row) => ReviewCheckoutJson.decode(row.data))),
      vulnerabilities: yield* loadVulnerabilityBooks(sql),
      schedules: yield* loadScheduleBook(sql),
      worktreeGenerations: yield* loadWorktreeGenerations(sql),
    };

    if (Predicate.isTagged(limitEvent, "HostSessionStartLimitChanged"))
      model = { ...model, sessionStartLimit: limitEvent.limit };

    model = withLoggedAsides(model, (yield* asideEventRows(sql)).map(decodeEventRow));

    // Constellations fold from the log; a later WorkspaceRemoved drops them again.
    const graph = (yield* graphEventRows(sql)).map(decodeEventRow);
    const leadTurns = yield* navigatorLeadTurnRows(sql, graph);

    const graphEvents =
      leadTurns.length === 0
        ? graph
        : [...graph, ...leadTurns].sort((a, b) => a.sequence - b.sequence);

    const cut = model.sequence;

    for (const envelope of graphEvents) model = foldGraphRow(model, envelope);

    // The Sessions loaded with today's pending requests, so replay needs no approval rows.
    return { ...dropSettledQuestions(model), sequence: cut };
  });
