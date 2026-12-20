/**
 * Sessions' search: Home's rows and Shared with you narrowed to those a query names, by title,
 * workspace, Host or owner.
 */
import type { ConstellationRow, Home, HomeHost, HomeRow, SessionRow } from "./home.ts";

/** Whether a row with these words is kept. */
export type Matcher = (words: ReadonlyArray<string>) => boolean;

/** Every word of the query must appear in the row, in any of its fields, whatever the case. */
export const matcherOf = (query: string): Matcher | null => {
  const terms = query
    .toLowerCase()
    .split(/\s+/u)
    .filter((term) => term !== "");

  if (terms.length === 0) return null;

  return (words) => {
    const text = words.join("\n").toLowerCase();

    return terms.every((term) => text.includes(term));
  };
};

export interface SearchScope {
  /** The name of a Constellation's Workspace: its row carries only the id. */
  readonly workspaceOf: (row: ConstellationRow) => string;
  /** How many of Shared with you's rows the query keeps (`searchShared`); they count as matches. */
  readonly sharedMatches: number;
}

/** A Constellation row's Workspace name, from the Host it is on. */
export const workspaceOfRow =
  (hosts: ReadonlyArray<HomeHost>): SearchScope["workspaceOf"] =>
  (row) =>
    hosts
      .find((host) => host.hostId === row.hostId)
      ?.followed.state.workspaces.get(row.constellation.workspaceId)?.name ?? "";

const HOME_ONLY: SearchScope = { workspaceOf: () => "", sharedMatches: 0 };

const sessionWords = (row: SessionRow): ReadonlyArray<string> => [
  row.session.title,
  row.workspaceName,
  row.hostName,
];

const wordsOf = (row: HomeRow, scope: SearchScope): ReadonlyArray<string> =>
  row.kind === "session"
    ? sessionWords(row)
    : [
        row.constellation.name,
        row.hostName,
        scope.workspaceOf(row),
        row.lead?.title ?? "",
        ...(row.navigator === null ? [] : sessionWords(row.navigator)),
      ];

export interface SearchedHome {
  readonly home: Home;
  /** A query was typed and nothing matches it, on Home or in Shared with you, though Home has rows. */
  readonly noMatches: boolean;
}

export const searchHome = (
  home: Home,
  query: string,
  scope: SearchScope = HOME_ONLY
): SearchedHome => {
  const matches = matcherOf(query);

  if (matches === null || home.empty !== null) return { home, noMatches: false };

  const keeps = (row: HomeRow) => matches(wordsOf(row, scope));

  const sections = {
    needsYou: home.sections.needsYou.filter(keeps),
    working: home.sections.working.filter(keeps),
    recent: home.sections.recent.filter(keeps),
  };

  const kept = sections.needsYou.length + sections.working.length + sections.recent.length;

  return {
    home: { ...home, sections },
    noMatches: kept + scope.sharedMatches === 0,
  };
};

interface SharedInvite {
  readonly title: string;
  readonly owner: string;
}

interface SharedGroupOf<Row> {
  readonly owner: string;
  readonly rows: ReadonlyArray<Row>;
}

export interface SearchedShared<Invite, Group> {
  readonly invites: ReadonlyArray<Invite>;
  readonly groups: ReadonlyArray<Group>;
  /** Invites and shared rows kept. */
  readonly count: number;
}

/** Shared with you under the same query: a row is found by its title or its owner's name. */
export const searchShared = <
  Invite extends SharedInvite,
  Row extends { readonly title: string },
  Group extends SharedGroupOf<Row>,
>(
  invites: ReadonlyArray<Invite>,
  groups: ReadonlyArray<Group>,
  matches: Matcher | null
): SearchedShared<Invite, Group> => {
  const keptInvites =
    matches === null ? invites : invites.filter((row) => matches([row.title, row.owner]));

  const keptGroups =
    matches === null
      ? groups
      : groups.flatMap((group) => {
          const rows = group.rows.filter((row) => matches([row.title, group.owner]));

          return rows.length === 0 ? [] : [{ ...group, rows }];
        });

  return {
    invites: keptInvites,
    groups: keptGroups,
    count: keptInvites.length + keptGroups.reduce((sum, group) => sum + group.rows.length, 0),
  };
};
