/**
 * A Host as an Extension sees it: its Workspaces, its Agent Sessions and the
 * approvals waiting on the user, folded from `subscribeHost` the way the
 * Daemon folds its log. A Snapshot resets it.
 */
import {
  type ApprovalRequest,
  attentionRequests,
  type ConstellationListings,
  constellationListings,
  foldConstellationListings,
  navigatedLeads,
  orderWorkspaces,
  sessionNeedsYou,
  type Capability,
  type DomainEvent,
  type HostStreamItem,
  isWorkerSession,
  type Sequence,
  type Workspace,
  withWorkspace,
} from "@polaris/protocol";
import { Match } from "effect";
import { eventSessionId, foldSessionFields, type Session } from "./sessionFields.ts";

export type { Session };

export interface SessionEntry {
  readonly session: Session;
  readonly pendingApprovals: ReadonlyArray<ApprovalRequest>;
  /** The Lead's Navigator handles its questions; use sessionNeedsYou for badges. */
  readonly quietLead?: boolean;
  /** The latest user-sent Turn's prompt, cut short; null before the first. */
  readonly lastTurnPreview: string | null;
  /** The latest Turn, for `interrupt`; absent before the first, and at first from an older Daemon. */
  readonly latestTurnId?: string;
}

export interface HostView {
  readonly hostId: string;
  readonly hostName: string;
  /** False while the SDK reconnects; the rest is as last seen. */
  readonly connected: boolean;
  /** Why the Host can't be shown (`subscribeHosts` only); null otherwise. */
  readonly error: Error | null;
  /** What the Host's Daemon announced in `hello`, e.g. `session.plan-mode`; empty until reached. */
  readonly capabilities: ReadonlyArray<Capability>;
  /** The pinned Workspaces, in the user's order on that Host (`Workspace.position`). */
  readonly workspaces: ReadonlyArray<Workspace>;
  /**
   * Most recently updated first; archived sessions are left out, and so are Constellation
   * workers' unless they need you (`AgentSession.worker`): their Lead stands for them.
   */
  readonly sessions: ReadonlyArray<SessionEntry>;
  /** The archived sessions, most recently updated first; workers' left out. */
  readonly archived: ReadonlyArray<SessionEntry>;
  /** Requests that need the user, workers' included, oldest first. */
  readonly approvals: ReadonlyArray<ApprovalRequest>;
}

/** The fold's state: maps by id, and the last sequence applied. */
export interface HostState {
  readonly sequence: Sequence;
  readonly synchronized: boolean;
  readonly workspaces: ReadonlyMap<string, Workspace>;
  readonly sessions: ReadonlyMap<string, SessionEntry>;
  readonly listings: ConstellationListings;
}

export const emptyHostState: HostState = {
  // SAFETY: sequences start at 1, so 0 precedes every real one.
  sequence: 0 as Sequence,
  synchronized: false,
  workspaces: new Map(),
  sessions: new Map(),
  listings: constellationListings(),
};

const withEntry = <V>(map: ReadonlyMap<string, V>, key: string, value: V | undefined) => {
  const next = new Map(map);

  if (value === undefined) next.delete(key);
  else next.set(key, value);

  return next;
};

type Fold = (state: HostState) => HostState;

type EntryChange = (entry: SessionEntry) => SessionEntry;

const onSession =
  (sessionId: string, change: EntryChange): Fold =>
  (state) => {
    const entry = state.sessions.get(sessionId);

    return entry === undefined
      ? state
      : { ...state, sessions: withEntry(state.sessions, sessionId, change(entry)) };
  };

const withoutRequest =
  (requestId: string): EntryChange =>
  (entry) => ({
    ...entry,
    pendingApprovals: entry.pendingApprovals.filter((request) => request.id !== requestId),
  });

const unchanged: Fold = (state) => state;

const withEntryWorkspace =
  (workspace: Workspace): Fold =>
  (state) => ({ ...state, workspaces: withEntry(state.workspaces, workspace.id, workspace) });

/** What an event changes beyond the session's own fields (`sessionFields.ts`). */
const fold = (event: DomainEvent): Fold =>
  Match.value(event).pipe(
    Match.tags({
      WorkspaceRegistered: ({ workspace }) => withEntryWorkspace(workspace),
      WorkspaceUpdated: ({ workspace }) => withEntryWorkspace(workspace),
      // A removed Workspace takes its sessions with it (docs/adr/0086).
      WorkspaceRemoved:
        ({ workspaceId }): Fold =>
        (state) => ({
          ...state,
          workspaces: withEntry(state.workspaces, workspaceId, undefined),
          sessions: new Map(
            [...state.sessions].filter(([, entry]) => entry.session.workspaceId !== workspaceId)
          ),
        }),
      SessionGrantRemembered:
        ({ scope, workspaceId, kind }): Fold =>
        (state) => {
          const workspace = state.workspaces.get(workspaceId);

          return scope === "session" || workspace === undefined
            ? state
            : withEntryWorkspace(
                withWorkspace(workspace, {
                  sessionGrant: [...new Set([...workspace.sessionGrant, kind])],
                })
              )(state);
        },
      SessionCreated:
        ({ session, starter }): Fold =>
        (state) => ({
          ...state,
          sessions: withEntry(state.sessions, session.id, {
            session: Object.assign({}, session, { starter }),
            pendingApprovals: [],
            lastTurnPreview: null,
          }),
        }),
      TurnStarted: ({ turn }) =>
        onSession(turn.sessionId, (entry) => ({
          ...entry,
          latestTurnId: turn.id,
          lastTurnPreview: turn.trigger == null ? turn.prompt.slice(0, 140) : entry.lastTurnPreview,
        })),
      ApprovalRequested: ({ request }) =>
        onSession(request.sessionId, (entry) => ({
          ...entry,
          pendingApprovals: [...withoutRequest(request.id)(entry).pendingApprovals, request],
        })),
      ApprovalResolved: ({ sessionId, requestId }) =>
        onSession(sessionId, withoutRequest(requestId)),
      ApprovalWithdrawn: ({ sessionId, requestId }) =>
        onSession(sessionId, withoutRequest(requestId)),
    }),
    Match.orElse(() => unchanged)
  );

const foldFields = (state: HostState, event: DomainEvent, at: string): HostState => {
  const sessionId = eventSessionId(event);
  const entry = sessionId === null ? undefined : state.sessions.get(sessionId);

  if (sessionId === null || entry === undefined) return state;

  const session = foldSessionFields(entry.session, event, at, {
    latestTurnId: entry.latestTurnId,
  });

  return onSession(sessionId, (current) => ({ ...current, session }))(state);
};

/** Applies one item of the Host's feed. Replayed events (an old sequence) are ignored. */
export const applyHostItem = (state: HostState, item: HostStreamItem): HostState =>
  Match.value(item).pipe(
    Match.tagsExhaustive({
      Snapshot: (snapshot): HostState => ({
        sequence: snapshot.sequence,
        synchronized: false,
        workspaces: new Map(snapshot.workspaces.map((workspace) => [workspace.id, workspace])),
        listings: constellationListings(snapshot.constellations),
        sessions: new Map(
          snapshot.sessions.map((summary) => [
            summary.session.id,
            {
              session: summary.session,
              pendingApprovals: summary.pendingApprovals,
              lastTurnPreview: summary.lastTurnPreview,
              ...(summary.latestTurnId === undefined
                ? undefined
                : { latestTurnId: summary.latestTurnId }),
            },
          ])
        ),
      }),
      Event: ({ envelope }) =>
        envelope.sequence <= state.sequence
          ? state
          : {
              ...foldFields(fold(envelope.event)(state), envelope.event, envelope.occurredAt),
              sequence: envelope.sequence,
              listings: foldConstellationListings(state.listings, envelope.event),
            },
      SessionAttention: () => state,
      Synchronized: ({ sequence }): HostState => ({ ...state, sequence, synchronized: true }),
    })
  );

export const hostView = (
  state: HostState,
  host: { readonly hostId: string; readonly hostName: string },
  connected: boolean,
  capabilities: ReadonlyArray<Capability> = []
): HostView => {
  const newestFirst = [...state.sessions.values()].sort((a, b) =>
    b.session.updatedAt.localeCompare(a.session.updatedAt)
  );

  const quiet = navigatedLeads(state.listings);

  const active = newestFirst
    .filter((entry) => entry.session.state !== "archived")
    .map((entry) => (quiet.has(entry.session.id) ? { ...entry, quietLead: true } : entry));

  return {
    ...host,
    connected,
    error: null,
    capabilities,
    workspaces: orderWorkspaces(state.workspaces.values()).filter((workspace) => !workspace.hidden),
    sessions: active.filter((entry) => !isWorkerSession(entry.session) || sessionNeedsYou(entry)),
    archived: newestFirst.filter(
      (entry) => entry.session.state === "archived" && !isWorkerSession(entry.session)
    ),
    approvals: active
      .flatMap(attentionRequests)
      .sort((a, b) => a.openedAt.localeCompare(b.openedAt)),
  };
};
