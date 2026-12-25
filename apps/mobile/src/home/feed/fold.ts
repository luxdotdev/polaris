/**
 * One Host's feed as Home reads it: Workspaces, agent sessions with their pending approvals,
 * and Constellations, folded from `subscribeHost` the way the Daemon folds its log.
 */
import {
  type AgentSession,
  type ApprovalKind,
  type ApprovalRequest,
  type Capability,
  type ConstellationSummary,
  constellationListings,
  foldConstellationListings,
  type DomainEvent,
  type HostStreamItem,
  type Turn,
  type Workspace,
} from "@polaris/protocol";
import { Match } from "effect";
import { stepLine } from "../../live/step.ts";

/** An agent session as plain data: the fold copies and patches it. */
export type Session = { readonly [K in keyof AgentSession]: AgentSession[K] };

/** A Constellation's listing as plain data. */
export type ConstellationListing = {
  readonly [K in keyof ConstellationSummary]: ConstellationSummary[K];
};

export interface SessionEntry {
  readonly session: Session;
  readonly pendingApprovals: ReadonlyArray<ApprovalRequest>;
  /** The latest Turn's reply as plain text, cut short; null before it says anything. */
  readonly replyPreview: string | null;
  /** Unseen (ADR 0140): when its latest Turn ended, null once seen on any Client. */
  readonly unseenSince?: string | null;
  /** On a row kept from the last launch: what its request was, never what it said (ADR 0168). */
  readonly asked?: ApprovalKind | null;
}

/** The newest tool step on the Host, for the Live Activity (src/live): Unix seconds. */
export interface FeedStep {
  readonly at: number;
  readonly sessionId: string;
  readonly line: string;
}

export interface HostFeedState {
  readonly sequence: number;
  /** True once the Daemon said everything up to now was sent. */
  readonly synchronized: boolean;
  readonly workspaces: ReadonlyMap<string, Workspace>;
  readonly sessions: ReadonlyMap<string, SessionEntry>;
  readonly constellations: ReadonlyMap<string, ConstellationListing>;
  /** Null until a tool step completes this launch: a Snapshot carries none. */
  readonly step: FeedStep | null;
}

export const emptyHostFeed: HostFeedState = {
  sequence: 0,
  synchronized: false,
  workspaces: new Map(),
  sessions: new Map(),
  constellations: new Map(),
  step: null,
};

const withEntry = <V>(map: ReadonlyMap<string, V>, key: string, value: V | undefined) => {
  const next = new Map(map);

  if (value === undefined) next.delete(key);
  else next.set(key, value);

  return next;
};

type Fold = (state: HostFeedState, at: string) => HostFeedState;

type Change = (entry: SessionEntry) => SessionEntry;

const unchanged: Fold = (state) => state;

const onSession =
  (sessionId: string, change: Change): Fold =>
  (state, at) => {
    const entry = state.sessions.get(sessionId);

    if (entry === undefined) return state;
    const next = change(entry);
    const session = { ...next.session, updatedAt: at };

    return { ...state, sessions: withEntry(state.sessions, sessionId, { ...next, session }) };
  };

const patch =
  (fields: Partial<Session>): Change =>
  (entry) => ({ ...entry, session: { ...entry.session, ...fields } });

const withoutRequest =
  (sessionId: string, requestId: string): Change =>
  (entry) => ({
    ...entry,
    pendingApprovals: entry.pendingApprovals.filter(
      (request) => request.id !== requestId || request.sessionId !== sessionId
    ),
  });

/** Idle compaction's Turn (ENG-570) moves nothing the user reads: the last reply stays. */
const onTurn = (turn: Turn): Fold =>
  onSession(turn.sessionId, (entry) => ({
    ...patch({ turnCount: Math.max(entry.session.turnCount, turn.index + 1) })(entry),
    replyPreview:
      turn.idleCompaction === true ? entry.replyPreview : (turn.replyPreview ?? entry.replyPreview),
  }));

/** Seen or Unseen alone, as the Daemon folds it: `updatedAt` stays, so no list reorders. */
const withUnseen =
  (sessionId: string, unseenSince: string | null): Fold =>
  (state) => {
    const entry = state.sessions.get(sessionId);

    return entry === undefined
      ? state
      : { ...state, sessions: withEntry(state.sessions, sessionId, { ...entry, unseenSince }) };
  };

/** A Turn ending leaves its session Unseen, on a Host that announced `session.unseen`. */
const onTurnEnded =
  (turn: Turn, tracksUnseen: boolean): Fold =>
  (state, at) => {
    const next = onTurn(turn)(state, at);

    return turn.idleCompaction === true || !tracksUnseen
      ? next
      : withUnseen(turn.sessionId, turn.endedAt ?? at)(next, at);
  };

const withWorkspace =
  (workspace: Workspace): Fold =>
  (state) => ({ ...state, workspaces: withEntry(state.workspaces, workspace.id, workspace) });

const sessionFolds = {
  SessionCreated:
    ({ session }: { readonly session: AgentSession }): Fold =>
    (state) => ({
      ...state,
      sessions: withEntry(state.sessions, session.id, {
        session,
        pendingApprovals: [],
        replyPreview: null,
      }),
    }),
  SessionStateChanged: (event: Extract<DomainEvent, { _tag: "SessionStateChanged" }>) =>
    onSession(
      event.sessionId,
      patch({
        state: event.state,
        lastError: event.state === "failed" ? event.reason : null,
        limitResetsAt: event.state === "limited" ? (event.resetsAt ?? null) : null,
      })
    ),
  SessionRenamed: (event: Extract<DomainEvent, { _tag: "SessionRenamed" }>) =>
    onSession(event.sessionId, patch({ title: event.title })),
  SessionPinned: (event: Extract<DomainEvent, { _tag: "SessionPinned" }>) =>
    onSession(event.sessionId, patch({ pinnedAt: event.pinnedAt })),
  SessionBackgroundTasksChanged: (
    event: Extract<DomainEvent, { _tag: "SessionBackgroundTasksChanged" }>
  ) => onSession(event.sessionId, patch({ backgroundTasks: event.tasks })),
  TurnStarted: ({ turn }: { readonly turn: Turn }) => onTurn(turn),
};

const approvalFolds = (approvalSessionId?: string) => ({
  ApprovalRequested: ({ request }: { readonly request: ApprovalRequest }) =>
    onSession(approvalSessionId ?? request.sessionId, (entry) => ({
      ...entry,
      pendingApprovals: [
        ...withoutRequest(request.sessionId, request.id)(entry).pendingApprovals,
        request,
      ],
    })),
  ApprovalResolved: (event: Extract<DomainEvent, { _tag: "ApprovalResolved" }>) =>
    onSession(
      approvalSessionId ?? event.sessionId,
      withoutRequest(event.sessionId, event.requestId)
    ),
  ApprovalWithdrawn: (event: Extract<DomainEvent, { _tag: "ApprovalWithdrawn" }>) =>
    onSession(
      approvalSessionId ?? event.sessionId,
      withoutRequest(event.sessionId, event.requestId)
    ),
});

const fold = (event: DomainEvent, tracksUnseen: boolean, approvalSessionId?: string): Fold =>
  Match.value(event).pipe(
    Match.tags({
      ...sessionFolds,
      ...approvalFolds(approvalSessionId),
      TurnEnded: ({ turn }) => onTurnEnded(turn, tracksUnseen),
      SessionSeenChanged: ({ sessionId, unseenSince }) => withUnseen(sessionId, unseenSince),
      WorkspaceRegistered: ({ workspace }) => withWorkspace(workspace),
      WorkspaceUpdated: ({ workspace }) => withWorkspace(workspace),
      // A removed Workspace takes its sessions and constellations with it (docs/adr/0086).
      WorkspaceRemoved:
        ({ workspaceId }): Fold =>
        (state) => ({
          ...state,
          workspaces: withEntry(state.workspaces, workspaceId, undefined),
          sessions: new Map(
            [...state.sessions].filter(([, entry]) => entry.session.workspaceId !== workspaceId)
          ),
        }),
      TurnItemCompleted:
        ({ sessionId, item }): Fold =>
        (state, at) => {
          const line = stepLine(item);

          return line === null || !state.sessions.has(sessionId)
            ? state
            : { ...state, step: { at: Math.floor(Date.parse(at) / 1000), sessionId, line } };
        },
    }),
    Match.orElse(() => unchanged)
  );

const fromSnapshot = (snapshot: Extract<HostStreamItem, { _tag: "Snapshot" }>): HostFeedState => ({
  sequence: snapshot.sequence,
  synchronized: false,
  workspaces: new Map(snapshot.workspaces.map((workspace) => [workspace.id, workspace])),
  sessions: new Map(
    snapshot.sessions.map((summary) => [
      summary.session.id,
      {
        session: summary.session,
        pendingApprovals: summary.pendingApprovals,
        replyPreview: summary.session.lastReplyPreview ?? null,
        unseenSince: summary.unseenSince ?? null,
      },
    ])
  ),
  constellations: constellationListings(snapshot.constellations),
  step: null,
});

/**
 * Applies the items of a Host's feed, given what the Host announced: an older Daemon could never
 * clear Unseen. Replayed events (an old sequence) are ignored.
 */
export const hostItemFold =
  (capabilities: ReadonlyArray<Capability>) =>
  (state: HostFeedState, item: HostStreamItem): HostFeedState =>
    Match.value(item).pipe(
      Match.tagsExhaustive({
        Snapshot: fromSnapshot,
        Event: ({ envelope, approvalSessionId }) =>
          envelope.sequence <= state.sequence
            ? state
            : {
                ...fold(
                  envelope.event,
                  capabilities.includes("session.unseen"),
                  approvalSessionId
                )(state, envelope.occurredAt),
                sequence: envelope.sequence,
                constellations: foldConstellationListings(state.constellations, envelope.event),
              },
        SessionAttention: () => state,
        Synchronized: ({ sequence }): HostFeedState => ({ ...state, sequence, synchronized: true }),
      })
    );

/** The fold for a Host that announced nothing. */
export const applyHostItem = hostItemFold([]);
