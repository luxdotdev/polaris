/**
 * Folds the Host stream into this Host's Live Activity slice (docs/adr/0088): how many of the
 * user's agent sessions are working and since when, the newest tool step, and the oldest open
 * approval or question. Reviewer and walkthrough sessions are the Daemon's own and don't count. Pure.
 */
import {
  type AgentSession,
  type ApprovalRequest,
  type ConstellationListings,
  constellationListings,
  foldConstellationListings,
  navigatedLeads,
  requestNotifies,
  CELESTIAL_PLANETS,
  type DomainEvent,
  harnessEntry,
  type HostStreamItem,
  type TurnItem,
  plainAlwaysAllowed,
} from "@polaris/protocol";
import {
  commandLine,
  type HostSlice,
  type LiveLine,
  type LiveNeed,
  MAX_LIVE_CELESTIALS,
} from "@polaris/protocol/relay";
import { Match } from "effect";

interface Tracked {
  readonly title: string;
  /** The Harness kind, for the celestial's hue. */
  readonly harness: string;
  readonly body: string;
  /** Its working directory: a command's leading `cd` into it is dropped from the takeover. */
  readonly cwd: string;
  /** Unix seconds its working Turn started; null while it isn't working. */
  readonly since: number | null;
}

/** A step or need before the session's title and Harness are filled in at render. */
type Line = Omit<LiveLine, "session" | "harness">;

type Need = Omit<LiveNeed, "session" | "harness">;

interface TrackedNeed {
  readonly need: Need;
  readonly requestKind: ApprovalRequest["kind"];
  readonly displaySessionId: string;
}

const needKey = (sessionId: string, requestId: string) => JSON.stringify([sessionId, requestId]);

export interface SliceState {
  readonly synchronized: boolean;
  readonly sessions: ReadonlyMap<string, Tracked>;
  readonly step: Line | null;
  readonly needs: ReadonlyMap<string, TrackedNeed>;
  readonly listings: ConstellationListings;
  readonly quietLeads: ReadonlySet<string>;
}

export const emptySlice: SliceState = {
  synchronized: false,
  sessions: new Map(),
  step: null,
  needs: new Map(),
  listings: constellationListings(),
  quietLeads: new Set(),
};

const seconds = (iso: string) => Math.floor(Date.parse(iso) / 1000);

const isUsers = (session: AgentSession) => session.origin === null || session.origin === undefined;

const tracked = (session: AgentSession): Tracked => ({
  title: session.title,
  harness: session.harness,
  body: session.celestial ?? CELESTIAL_PLANETS[0],
  cwd: session.cwd,
  since:
    session.state === "working"
      ? seconds(session.currentUserTurn?.startedAt ?? session.updatedAt)
      : null,
});

const needOf = (request: ApprovalRequest, displaySessionId: string, cwd: string): TrackedNeed => {
  const line =
    request.kind === "command"
      ? commandLine(request.title, request.sessionId === displaySessionId ? [cwd] : [])
      : request.title;

  // Inline answers must carry the exact title; the question takeover opens the app.
  const appOnly =
    line !== request.title ||
    // The takeover always shows Always here, so what can't take it is answered in the app.
    !plainAlwaysAllowed(request);

  return {
    requestKind: request.kind,
    displaySessionId,
    need: {
      at: seconds(request.openedAt),
      sessionId: request.sessionId,
      line,
      requestId: request.id,
      kind: appOnly ? "question" : "approval",
    },
  };
};

/** A tool step's one line, or null for items that aren't tool steps. */
export const stepLine = (item: TurnItem): string | null =>
  Match.value(item).pipe(
    Match.tags({
      CommandExecution: ({ command }) => command,
      FileChange: ({ changes }) =>
        changes.length === 1 ? `Edit ${changes[0]?.path ?? ""}` : `Edit ${changes.length} files`,
      ToolCall: ({ title, name }) => title ?? name,
    }),
    Match.orElse(() => null)
  );

const withSession = (state: SliceState, sessionId: string, change: (s: Tracked) => Tracked) => {
  const session = state.sessions.get(sessionId);

  if (session === undefined) return state;
  const sessions = new Map(state.sessions);
  sessions.set(sessionId, change(session));

  return { ...state, sessions };
};

const withNeeds = (
  state: SliceState,
  change: (needs: Map<string, TrackedNeed>) => void
): SliceState => {
  const needs = new Map(state.needs);
  change(needs);

  return { ...state, needs };
};

const applyEvent = (
  state: SliceState,
  event: DomainEvent,
  occurredAt: string,
  approvalSessionId: string | undefined
): SliceState =>
  Match.value(event).pipe(
    Match.tags({
      SessionCreated: ({ session }) => {
        if (!isUsers(session)) return state;
        const sessions = new Map(state.sessions);
        sessions.set(session.id, tracked(session));

        return { ...state, sessions };
      },
      SessionRenamed: ({ sessionId, title }) =>
        withSession(state, sessionId, (s) => ({ ...s, title })),
      TurnStarted: ({ turn }) =>
        withSession(state, turn.sessionId, (s) => ({ ...s, since: seconds(turn.startedAt) })),
      TurnEnded: ({ turn }) => withSession(state, turn.sessionId, (s) => ({ ...s, since: null })),
      SessionStateChanged: ({ sessionId, state: next }) =>
        withSession(state, sessionId, (s) => ({
          ...s,
          since: next === "working" ? (s.since ?? seconds(occurredAt)) : null,
        })),
      TurnItemCompleted: ({ sessionId, item }) => {
        const line = stepLine(item);

        return line === null || !state.sessions.has(sessionId)
          ? state
          : { ...state, step: { at: seconds(occurredAt), sessionId, line } };
      },
      ApprovalRequested: ({ request }) => {
        const displaySessionId = approvalSessionId ?? request.sessionId;
        const session = state.sessions.get(displaySessionId);

        return session === undefined
          ? state
          : withNeeds(state, (needs) =>
              needs.set(
                needKey(request.sessionId, request.id),
                needOf(request, displaySessionId, session.cwd)
              )
            );
      },
      ApprovalResolved: ({ sessionId, requestId }) =>
        withNeeds(state, (needs) => needs.delete(needKey(sessionId, requestId))),
      ApprovalWithdrawn: ({ sessionId, requestId }) =>
        withNeeds(state, (needs) => needs.delete(needKey(sessionId, requestId))),
    }),
    Match.orElse(() => state)
  );

export const sliceItem = (state: SliceState, item: HostStreamItem): SliceState =>
  Match.value(item).pipe(
    Match.tagsExhaustive({
      Snapshot: (snapshot): SliceState => {
        const users = snapshot.sessions.filter((summary) => isUsers(summary.session));
        const listings = constellationListings(snapshot.constellations);

        return {
          synchronized: false,
          listings,
          quietLeads: navigatedLeads(listings),
          sessions: new Map(users.map((s) => [s.session.id, tracked(s.session)])),
          step: null,
          needs: new Map(
            users.flatMap((s) =>
              s.pendingApprovals.map(
                (r) => [needKey(r.sessionId, r.id), needOf(r, s.session.id, s.session.cwd)] as const
              )
            )
          ),
        };
      },
      SessionAttention: () => state,
      Synchronized: (): SliceState => ({ ...state, synchronized: true }),
      Event: ({ envelope, approvalSessionId }) => {
        const listings = foldConstellationListings(state.listings, envelope.event);

        const next =
          listings === state.listings
            ? state
            : { ...state, listings, quietLeads: navigatedLeads(listings) };

        return applyEvent(next, envelope.event, envelope.occurredAt, approvalSessionId);
      },
    })
  );

const visibleNeeds = (state: SliceState) =>
  [...state.needs].filter(([, { need, requestKind }]) =>
    requestNotifies(state.quietLeads.has(need.sessionId), requestKind)
  );

export const visibleNeedKeys = (state: SliceState) => visibleNeeds(state).map(([key]) => key);

/** The slice without `seq`, which the notifier sets as it sends. */
export type SliceContent = Omit<HostSlice, "seq">;

export const renderSlice = (
  state: SliceState,
  host: { readonly hostId: string; readonly hostName: string }
): SliceContent => {
  const title = (sessionId: string) => state.sessions.get(sessionId)?.title ?? "";

  // The push title's name ("Claude Code"); omitted for a session this fold doesn't know.
  const named = <L extends { readonly sessionId: string }>(line: L, displayId = line.sessionId) => {
    const kind = state.sessions.get(displayId)?.harness;

    const out: L & { session: string; harness?: string } = {
      ...line,
      session: title(displayId),
    };

    if (kind !== undefined) out.harness = harnessEntry(kind)?.name ?? kind;

    return out;
  };

  const working = [...state.sessions.values()].flatMap((s) =>
    s.since === null ? [] : [{ ...s, since: s.since }]
  );

  const starts = working.map((s) => s.since);
  const needs = visibleNeeds(state);
  const oldest = needs.toSorted(([, a], [, b]) => a.need.at - b.need.at)[0]?.[1];

  return {
    v: 1,
    hostId: host.hostId,
    host: host.hostName,
    working: starts.length,
    since: starts.length === 0 ? null : Math.min(...starts),
    step: state.step === null ? null : named(state.step),
    need: oldest === undefined ? null : named(oldest.need, oldest.displaySessionId),
    needs: needs.length,
    celestials: working
      .sort((a, b) => b.since - a.since)
      .slice(0, MAX_LIVE_CELESTIALS)
      .map(({ body, harness }) => `${harness}/${body}`),
  };
};

/** Whether `state` has a request `sent` didn't: a Needs You goes out at once, with an alert. */
export const opensNeed = (sent: ReadonlySet<string>, state: SliceState): boolean =>
  visibleNeeds(state).some(([key]) => !sent.has(key));
