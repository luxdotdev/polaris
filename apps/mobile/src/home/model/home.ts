/**
 * Home (Paper H4) as data: the summary, the workspace chips and the sections ranked needs you,
 * working, recent, built from every Host's followed feed. Pure, so every state is testable.
 */
import {
  type ApprovalKind,
  type ApprovalRequest,
  attentionRequests,
  type ConnectionState,
  isWorkerSession,
  navigatedLeads,
  orderWorkspaces,
  sessionNeedsYou,
} from "@polaris/protocol";
import type { FollowedHost } from "../feed/follow.ts";
import type { ConstellationListing, Session, SessionEntry } from "../feed/fold.ts";
import { AWAY_WORD } from "./away.ts";
import { counted, harnessName, shortHostName } from "./format.ts";

export interface HomeHost {
  readonly hostId: string;
  readonly name: string;
  readonly connection: ConnectionState;
  readonly followed: FollowedHost;
  /** The last failure's own line (the relay or SSH's words); absent or null when there is none. */
  readonly failure?: string | null;
  /** Its rows are the last launch's: shown, never counted or answered (ENG-1821). */
  readonly cached?: boolean;
  /** Its first attempt or Snapshot is on its way: said quietly, in place of an away state. */
  readonly updating?: boolean;
}

/** Whether a Host's rows are as last seen: it is away, or hasn't confirmed them since the launch. */
export const isStale = (host: HomeHost): boolean =>
  host.connection !== "connected" || host.cached === true;

/** "Can't reach your hosts" (MX-AV): a Host's own failure line, and whether Polaris still tries. */
export interface Unreachable {
  /** Named by its Host when there are several; null when no Host has said why. */
  readonly failure: string | null;
  readonly reconnecting: boolean;
}

export const unreachableOf = (hosts: ReadonlyArray<HomeHost>): Unreachable => {
  const failed = hosts.find((host) => (host.failure ?? "") !== "");
  const failure = failed?.failure ?? null;

  return {
    failure:
      failed === undefined || failure === null || hosts.length === 1
        ? failure
        : `${failed.name}: ${failure}`,
    reconnecting: hosts.some((host) => host.connection === "reconnecting"),
  };
};

export interface SessionRow {
  readonly kind: "session";
  readonly key: string;
  readonly hostId: string;
  readonly hostName: string;
  readonly workspaceName: string;
  readonly session: Session;
  /** The approval or question shown inline; null when nothing is pending. */
  readonly approval: ApprovalRequest | null;
  /** On a row kept from the last launch: the kind of request it had, to hold its place. */
  readonly asked?: ApprovalKind | null;
  readonly replyPreview: string | null;
  /** When the row's age counts from (ms since epoch). */
  readonly since: number;
  /** The Host isn't connected or hasn't answered yet: the row is as last seen, not to act on. */
  readonly stale: boolean;
  /** Its Host's Connection State, which names a stale row's state (away.ts). */
  readonly connection: ConnectionState;
}

export interface ConstellationRow {
  readonly kind: "constellation";
  readonly key: string;
  readonly hostId: string;
  readonly hostName: string;
  readonly constellation: ConstellationListing;
  readonly lead: Session | null;
  /** The Navigator the Lead nests under (ADR 0124), while the Constellation runs; else null. */
  readonly navigator: SessionRow | null;
  readonly since: number;
  readonly stale: boolean;
  readonly connection: ConnectionState;
}

export type HomeRow = SessionRow | ConstellationRow;

export interface WorkspaceChip {
  /** Null for "All workspaces". */
  readonly name: string | null;
  readonly label: string;
  /** No Host can find the folder of any Workspace with this name. */
  readonly missing: boolean;
}

export type HomeEmpty =
  /** No Host is known yet: link this iPhone. */
  | "no-hosts"
  /** A Host is connected and its first snapshot hasn't arrived yet. */
  | "loading"
  /** A connected Host's Daemon refused its feed, and nothing else is on its way. */
  | "refused"
  /** Hosts are known but none has been reached this launch. */
  | "unreachable"
  /** Reached, with no agent sessions at all. */
  | "no-sessions"
  /** Agent sessions exist, none in the chosen workspace. */
  | "filtered";

export interface Home {
  readonly hostCount: number;
  readonly needsYou: number;
  readonly working: number;
  /** A Host that isn't connected, named ("Linux VM reconnecting"), or a count of them. */
  readonly attention: string | null;
  /** A Host is on its way: the counts are of the Hosts that have answered. */
  readonly updating: boolean;
  /** Every Host has answered since the launch, so a count of none is true. */
  readonly confirmed: boolean;
  readonly workspaceCount: number;
  readonly chips: ReadonlyArray<WorkspaceChip>;
  readonly sections: {
    readonly needsYou: ReadonlyArray<SessionRow>;
    readonly working: ReadonlyArray<HomeRow>;
    readonly recent: ReadonlyArray<HomeRow>;
  };
  readonly empty: HomeEmpty | null;
}

/** Recent stops here; older agent sessions stay on the Desktop App's list. */
export const RECENT_LIMIT = 30;

export const WORKING: ReadonlySet<Session["state"]> = new Set(["starting", "working"]);

export const ACTIVE_CONSTELLATION: ReadonlySet<ConstellationListing["state"]> = new Set([
  "planning",
  "running",
  "paused",
]);

const attentionLine = (hosts: ReadonlyArray<HomeHost>): string | null => {
  const words = hosts.flatMap((host) =>
    host.connection === "connected"
      ? []
      : [{ name: shortHostName(host.name), word: AWAY_WORD[host.connection] }]
  );

  const [first] = words;

  if (first === undefined) return null;

  if (words.length === 1) return `${first.name} ${first.word}`;

  if (words.length === hosts.length && words.every(({ word }) => word === first.word))
    return `All hosts ${first.word}`;

  return `${counted(words.length, "host")} not connected`;
};

export const isListed = (session: Session) =>
  session.state !== "archived" && session.origin == null;

interface Placed {
  readonly host: HomeHost;
  readonly entry: SessionEntry;
  readonly workspaceName: string;
  readonly quietLead: boolean;
}

const placedSessions = (hosts: ReadonlyArray<HomeHost>): ReadonlyArray<Placed> =>
  hosts.flatMap((host) => {
    const quiet = navigatedLeads(host.followed.state.constellations);

    return [...host.followed.state.sessions.values()].flatMap((entry) =>
      isListed(entry.session)
        ? [
            {
              host,
              entry,
              workspaceName:
                host.followed.state.workspaces.get(entry.session.workspaceId)?.name ?? "",
              quietLead: quiet.has(entry.session.id),
            },
          ]
        : []
    );
  });

const sessionRow = ({ host, entry, workspaceName, quietLead }: Placed): SessionRow => {
  const approval = attentionRequests({ ...entry, quietLead })[0] ?? null;

  return {
    kind: "session",
    key: `${host.hostId}/${entry.session.id}`,
    hostId: host.hostId,
    hostName: shortHostName(host.name),
    workspaceName,
    session: entry.session,
    approval,
    asked: entry.asked ?? null,
    replyPreview: entry.replyPreview,
    since: Date.parse(approval?.openedAt ?? entry.session.updatedAt),
    stale: isStale(host),
    connection: host.connection,
  };
};

const needsYou = (placed: Placed) =>
  sessionNeedsYou({ ...placed.entry, quietLead: placed.quietLead });

/** A running Constellation's Navigator, when this Host lists it; a finished one's is a plain row. */
const navigatorOf = (
  host: HomeHost,
  constellation: ConstellationListing,
  placed: ReadonlyArray<Placed>
): SessionRow | null => {
  const id = constellation.navigatorSessionId ?? null;

  if (id === null || constellation.state === "completed") return null;
  const found = placed.find((p) => p.host.hostId === host.hostId && p.entry.session.id === id);

  return found === undefined ? null : sessionRow(found);
};

const constellationRows = (
  hosts: ReadonlyArray<HomeHost>,
  placed: ReadonlyArray<Placed>,
  inWorkspace: (host: HomeHost, workspaceId: string) => boolean
): ReadonlyArray<ConstellationRow> =>
  hosts.flatMap((host) =>
    [...host.followed.state.constellations.values()].flatMap((constellation) => {
      if (constellation.state === "archived" || !inWorkspace(host, constellation.workspaceId))
        return [];
      const lead = host.followed.state.sessions.get(constellation.leadSessionId)?.session ?? null;
      const navigator = navigatorOf(host, constellation, placed);
      const leadSince = Date.parse(lead?.updatedAt ?? constellation.createdAt);

      return [
        {
          kind: "constellation" as const,
          key: `${host.hostId}/constellation/${constellation.id}`,
          hostId: host.hostId,
          hostName: shortHostName(host.name),
          constellation,
          lead,
          navigator,
          since: Math.max(
            leadSince,
            navigator === null ? leadSince : Date.parse(navigator.session.updatedAt)
          ),
          stale: isStale(host),
          connection: host.connection,
        },
      ];
    })
  );

const newestFirst = (a: HomeRow, b: HomeRow) => b.since - a.since;

/** Each Host's Workspaces in the user's order (ADR 0152); one not pinned only while it has sessions. */
const chipsOf = (hosts: ReadonlyArray<HomeHost>, placed: ReadonlyArray<Placed>) => {
  const used = new Set(placed.map((p) => p.workspaceName));

  const names = hosts.flatMap((host) =>
    orderWorkspaces(host.followed.state.workspaces.values()).flatMap(({ hidden, name }) =>
      hidden && !used.has(name) ? [] : [name]
    )
  );

  return [...new Set(names)];
};

/** The names whose every Workspace is missing: a chip stands for its name on all Hosts. */
export const missingWorkspaces = (hosts: ReadonlyArray<HomeHost>): ReadonlySet<string> => {
  const workspaces = hosts.flatMap((host) => [...host.followed.state.workspaces.values()]);
  const found = new Set(workspaces.flatMap((w) => (w.missing ? [] : [w.name])));

  return new Set(workspaces.flatMap((w) => (found.has(w.name) ? [] : [w.name])));
};

export interface HostReach {
  readonly connection: ConnectionState;
  readonly seen: boolean;
  readonly refused: boolean;
}

export const reachOf = (host: HomeHost): HostReach => ({
  connection: host.connection,
  seen: host.followed.seen,
  refused: host.followed.error !== null,
});

/**
 * The first connected Host's refusal in the Daemon's words, named by its Host only when there are
 * several, as `unreachableOf` does; null when no Host refused.
 */
export const refusalOf = (hosts: ReadonlyArray<HomeHost>): string | null => {
  const host = hosts.find((h) => h.connection === "connected" && h.followed.error !== null);
  const error = host?.followed.error ?? null;

  if (host === undefined || error === null) return null;

  return hosts.length === 1 ? error : `${shortHostName(host.name)}: ${error}`;
};

/** On its way: connected, or quietly so, with neither a Snapshot nor a refusal yet. */
export const waiting = (host: HostReach) =>
  host.connection === "connected" && !host.seen && !host.refused;

export const emptyOf = (
  hosts: ReadonlyArray<HostReach>,
  listed: number,
  shown: number
): HomeEmpty | null => {
  if (hosts.length === 0) return "no-hosts";

  if (shown > 0) return null;

  if (listed > 0) return "filtered";

  // A Host still on its way keeps Home loading; a refusal is said, never left loading (18-2).
  if (hosts.some(waiting)) return "loading";

  if (hosts.some((host) => host.connection === "connected" && host.refused)) return "refused";

  return hosts.some((host) => host.seen) ? "no-sessions" : "unreachable";
};

export const buildHome = (hosts: ReadonlyArray<HomeHost>, workspace: string | null): Home => {
  const placed = placedSessions(hosts);
  const shown = placed.filter((p) => workspace === null || p.workspaceName === workspace);

  const inWorkspace = (host: HomeHost, workspaceId: string) =>
    workspace === null || host.followed.state.workspaces.get(workspaceId)?.name === workspace;

  const constellations = constellationRows(hosts, placed, inWorkspace);

  const nested = new Set(
    constellations.flatMap((row) => [
      `${row.hostId}/${row.constellation.leadSessionId}`,
      ...(row.navigator === null ? [] : [row.navigator.key]),
    ])
  );

  const isNested = (p: Placed) => nested.has(`${p.host.hostId}/${p.entry.session.id}`);

  // A worker is reached through its Lead's row, and a Lead through its Navigator's (ENG-586,
  // ADR 0124); only their Needs You is listed apart.
  const needing = shown.filter(needsYou).map(sessionRow);

  const rest = shown.filter(
    (p) => !needsYou(p) && !isNested(p) && !isWorkerSession(p.entry.session)
  );

  const working = [
    ...constellations.filter((row) => ACTIVE_CONSTELLATION.has(row.constellation.state)),
    ...rest.filter((p) => WORKING.has(p.entry.session.state)).map(sessionRow),
  ].sort(newestFirst);

  const recent = [
    ...constellations.filter((row) => !ACTIVE_CONSTELLATION.has(row.constellation.state)),
    ...rest.filter((p) => !WORKING.has(p.entry.session.state)).map(sessionRow),
  ]
    .sort(newestFirst)
    .slice(0, RECENT_LIMIT);

  // A cached row is drawn in its place but never counted: only its Host knows if it still holds.
  const confirmed = placed.filter((p) => p.host.cached !== true);
  const names = chipsOf(hosts, placed);
  const missing = missingWorkspaces(hosts);

  return {
    hostCount: hosts.length,
    needsYou: confirmed.filter(needsYou).length,
    working: confirmed.filter(
      (p) => !needsYou(p) && !isWorkerSession(p.entry.session) && WORKING.has(p.entry.session.state)
    ).length,
    attention: attentionLine(hosts),
    updating: hosts.some((host) => host.updating === true),
    confirmed: hosts.every((host) => host.cached !== true && host.updating !== true),
    workspaceCount: names.length,
    chips: [
      { name: null, label: "All workspaces", missing: false },
      ...names.map((name) => ({ name, label: name, missing: missing.has(name) })),
    ],
    sections: {
      needsYou: needing.sort((a, b) => a.since - b.since),
      working,
      recent,
    },
    empty: emptyOf(
      hosts.map(reachOf),
      placed.length,
      needing.length + working.length + recent.length
    ),
  };
};

/** "Codex · Vega Studio · polaris": who, where, which workspace. */
export const whereLine = (row: SessionRow, withHost = true): string =>
  [harnessName(row.session.harness), withHost ? row.hostName : "", row.workspaceName]
    .filter((part) => part !== "")
    .join(" · ");
