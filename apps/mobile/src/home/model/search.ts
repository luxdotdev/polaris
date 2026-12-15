/** Sessions' search: Home's rows narrowed to those a query names, by title, workspace or Host. */
import type { Home, HomeRow, SessionRow } from "./home.ts";

const sessionWords = (row: SessionRow): ReadonlyArray<string> => [
  row.session.title,
  row.workspaceName,
  row.hostName,
];

const wordsOf = (row: HomeRow): ReadonlyArray<string> =>
  row.kind === "session"
    ? sessionWords(row)
    : [
        row.constellation.name,
        row.hostName,
        row.lead?.title ?? "",
        ...(row.navigator === null ? [] : sessionWords(row.navigator)),
      ];

export interface SearchedHome {
  readonly home: Home;
  /** A query was typed and no row matches it, though Home has rows. */
  readonly noMatches: boolean;
}

/** Every word of the query must appear in the row, in any of its fields, whatever the case. */
export const searchHome = (home: Home, query: string): SearchedHome => {
  const terms = query
    .toLowerCase()
    .split(/\s+/u)
    .filter((term) => term !== "");

  if (terms.length === 0 || home.empty !== null) return { home, noMatches: false };

  const matches = (row: HomeRow) => {
    const text = wordsOf(row).join("\n").toLowerCase();

    return terms.every((term) => text.includes(term));
  };

  const sections = {
    needsYou: home.sections.needsYou.filter(matches),
    working: home.sections.working.filter(matches),
    recent: home.sections.recent.filter(matches),
  };

  return {
    home: { ...home, sections },
    noMatches: sections.needsYou.length + sections.working.length + sections.recent.length === 0,
  };
};
