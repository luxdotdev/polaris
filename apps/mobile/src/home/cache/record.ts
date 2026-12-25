/**
 * One Host's Home feed as the phone keeps it between launches (ENG-1821): only what Home needs to
 * draw its rows. No reply text, error text, path or request is kept (only a request's kind), so nothing here can be answered.
 */
import {
  AgentSession,
  ApprovalKind,
  type ApprovalRequest,
  attentionRequests,
  ConstellationSummary,
  HostId,
  isWorkerSession,
  navigatedLeads,
  sessionNeedsYou,
  Workspace,
} from "@polaris/protocol";
import { Option, Schema } from "effect";
import { emptyHostFeed, type HostFeedState, type SessionEntry } from "../feed/fold.ts";
import { ACTIVE_CONSTELLATION, isListed, WORKING } from "../model/home.ts";

/** Bumped when the shape changes: a file of another version reads as nothing known. */
export const RECORD_VERSION = 1;

/** Past this many characters a file isn't parsed; the caps below keep a record well under it. */
export const MAX_RECORD_CHARS = 200_000;

export const MAX_SESSIONS = 60;

export const MAX_CONSTELLATIONS = 20;

export const MAX_WORKSPACES = 60;

/** A row shows one or two lines of its title. */
export const MAX_TEXT = 200;

/** A Host not seen for this long, or one that revoked this phone unheard, reads as nothing known. */
export const MAX_AGE_MS = 7 * 24 * 60 * 60_000;

const session = AgentSession.fields;

const workspace = Workspace.fields;

const constellation = ConstellationSummary.fields;

const KeptSession = Schema.Struct({
  id: session.id,
  workspaceId: session.workspaceId,
  harness: session.harness,
  title: session.title,
  state: session.state,
  celestial: session.celestial,
  turnCount: session.turnCount,
  currentUserTurn: session.currentUserTurn,
  acceptedThroughIndex: session.acceptedThroughIndex,
  pinnedAt: session.pinnedAt,
  createdAt: session.createdAt,
  updatedAt: session.updatedAt,
  /** The kind of request it waits on, so its card keeps its size; never what it says. */
  asked: Schema.NullOr(ApprovalKind),
});

const KeptWorkspace = Schema.Struct({
  id: workspace.id,
  name: workspace.name,
  hidden: workspace.hidden,
  position: Schema.NullOr(Schema.Number),
  registeredAt: workspace.registeredAt,
  missing: workspace.missing,
});

const KeptConstellation = Schema.Struct({
  id: constellation.id,
  workspaceId: constellation.workspaceId,
  leadSessionId: constellation.leadSessionId,
  navigatorSessionId: constellation.navigatorSessionId,
  navigatorEnabled: Schema.NullOr(Schema.Boolean),
  name: constellation.name,
  state: constellation.state,
  createdAt: constellation.createdAt,
});

const HostRecord = Schema.Struct({
  version: Schema.Literal(RECORD_VERSION),
  /** The whole id: the file's name is only a hash of it. */
  hostId: Schema.String,
  /** The Host's name as Home showed it, so the rows don't rename when it answers. */
  name: Schema.String,
  savedAt: Schema.Number,
  workspaces: Schema.Array(KeptWorkspace),
  sessions: Schema.Array(KeptSession),
  constellations: Schema.Array(KeptConstellation),
});

type HostRecord = typeof HostRecord.Type;

const Text = Schema.fromJsonString(HostRecord);

const decode = Schema.decodeUnknownOption(Text);

const encode = Schema.encodeSync(Text);

/** What a launch knows of a Host before it answers. */
export interface CachedHost {
  readonly name: string;
  readonly state: HostFeedState;
}

const short = (text: string) => text.slice(0, MAX_TEXT);

/** Needs you first, then working, then the rest: what the cap must not drop. */
const rank = (entry: SessionEntry, needsYou: boolean) => {
  if (needsYou) return 0;

  return WORKING.has(entry.session.state) ? 1 : 2;
};

const keptConstellations = (state: HostFeedState): HostRecord["constellations"] =>
  [...state.constellations.values()]
    .filter((listing) => listing.state !== "archived")
    .sort(
      (a, b) =>
        Number(ACTIVE_CONSTELLATION.has(b.state)) - Number(ACTIVE_CONSTELLATION.has(a.state)) ||
        b.createdAt.localeCompare(a.createdAt)
    )
    .slice(0, MAX_CONSTELLATIONS)
    .map((listing) => ({
      id: listing.id,
      workspaceId: listing.workspaceId,
      leadSessionId: listing.leadSessionId,
      navigatorSessionId: listing.navigatorSessionId,
      navigatorEnabled: listing.navigatorEnabled ?? null,
      name: short(listing.name),
      state: listing.state,
      createdAt: listing.createdAt,
    }));

/** A waiting row keeps its section and place without its request: its state says it needs you. */
const keptSession = (
  { session: from }: SessionEntry,
  request: ApprovalRequest | null,
  needsYou: boolean
): HostRecord["sessions"][number] => {
  const quiet = from.state === "needs-you" ? "working" : from.state;

  return {
    id: from.id,
    workspaceId: from.workspaceId,
    harness: from.harness,
    title: short(from.title),
    state: needsYou ? "needs-you" : quiet,
    celestial: from.celestial,
    turnCount: from.turnCount,
    currentUserTurn: from.currentUserTurn,
    acceptedThroughIndex: from.acceptedThroughIndex,
    pinnedAt: from.pinnedAt,
    createdAt: from.createdAt,
    updatedAt: request?.openedAt ?? from.updatedAt,
    asked: request?.kind ?? null,
  };
};

const keptSessions = (
  state: HostFeedState,
  constellations: HostRecord["constellations"]
): HostRecord["sessions"] => {
  const quiet = navigatedLeads(state.constellations);

  // A constellation's row takes its star and age from these.
  const drawn = new Set<string>(
    constellations.flatMap((c) => [c.leadSessionId, c.navigatorSessionId ?? c.leadSessionId])
  );

  const listed = [...state.sessions.values()].flatMap((entry) => {
    const placed = { ...entry, quietLead: quiet.has(entry.session.id) };
    const needsYou = sessionNeedsYou(placed);
    const request = needsYou ? (attentionRequests(placed)[0] ?? null) : null;

    // A worker is listed only while it needs you, as on Home.
    const shown = isListed(entry.session) && (needsYou || !isWorkerSession(entry.session));

    return shown ? [{ entry, request, needsYou }] : [];
  });

  const leads = listed.filter(({ entry }) => drawn.has(entry.session.id));

  const others = listed
    .filter(({ entry }) => !drawn.has(entry.session.id))
    .sort(
      (a, b) =>
        rank(a.entry, a.needsYou) - rank(b.entry, b.needsYou) ||
        b.entry.session.updatedAt.localeCompare(a.entry.session.updatedAt)
    )
    .slice(0, MAX_SESSIONS);

  return [...leads, ...others].map(({ entry, request, needsYou }) =>
    keptSession(entry, request, needsYou)
  );
};

const keptWorkspaces = (
  state: HostFeedState,
  sessions: HostRecord["sessions"]
): HostRecord["workspaces"] => {
  const used = new Set<string>(sessions.map((s) => s.workspaceId));

  return [...state.workspaces.values()]
    .sort((a, b) => Number(used.has(b.id)) - Number(used.has(a.id)))
    .slice(0, MAX_WORKSPACES)
    .map((from) => ({
      id: from.id,
      name: short(from.name),
      hidden: from.hidden,
      position: from.position ?? null,
      registeredAt: from.registeredAt,
      missing: from.missing,
    }));
};

/** The feed as a file's text; null when the Host's own ids make it too long to keep. */
export const recordText = (
  hostId: string,
  { name, state }: CachedHost,
  now: number
): string | null => {
  const constellations = keptConstellations(state);
  const sessions = keptSessions(state, constellations);

  const text = encode({
    version: RECORD_VERSION,
    hostId,
    name: short(name),
    savedAt: now,
    workspaces: keptWorkspaces(state, sessions),
    sessions,
    constellations,
  });

  return text.length > MAX_RECORD_CHARS ? null : text;
};

/** A row's session with nothing it doesn't draw: no path, Model, cursor or error. */
const sessionOf = (kept: Omit<HostRecord["sessions"][number], "asked">): AgentSession =>
  new AgentSession({
    ...kept,
    cwd: "",
    worktreeId: null,
    permissionMode: "supervised",
    model: null,
    effort: null,
    parentSessionId: null,
    forkedFromTurnId: null,
    harnessCursor: null,
    contextUsage: null,
    lastError: null,
  });

const workspaceOf = ({ position, ...kept }: HostRecord["workspaces"][number]): Workspace => {
  const drawn = { ...kept, path: "", isGitRepo: false, worktreeRoot: "" };

  return position === null ? new Workspace(drawn) : new Workspace({ ...drawn, position });
};

const constellationOf = (
  hostId: string,
  { navigatorEnabled, ...kept }: HostRecord["constellations"][number]
): ConstellationSummary => {
  const drawn = { ...kept, hostId: HostId.make(hostId) };

  return navigatorEnabled === null
    ? new ConstellationSummary(drawn)
    : new ConstellationSummary({ ...drawn, navigatorEnabled });
};

const stateOf = (hostId: string, record: HostRecord): HostFeedState => ({
  ...emptyHostFeed,
  workspaces: new Map(record.workspaces.map((kept) => [kept.id, workspaceOf(kept)])),
  sessions: new Map(
    record.sessions.map(({ asked, ...kept }) => [
      kept.id,
      { session: sessionOf(kept), pendingApprovals: [], replyPreview: null, asked },
    ])
  ),
  constellations: new Map(
    record.constellations.map((kept) => [kept.id, constellationOf(hostId, kept)])
  ),
});

/** What a file says about `hostId`; null when it is missing, old, corrupt or another Host's. */
export const parseRecord = (
  hostId: string,
  text: string | null,
  now: number
): CachedHost | null => {
  if (text === null || text.length > MAX_RECORD_CHARS) return null;
  const record = Option.getOrNull(decode(text));

  if (record === null || record.hostId !== hostId || now - record.savedAt > MAX_AGE_MS) return null;

  return { name: record.name, state: stateOf(hostId, record) };
};
