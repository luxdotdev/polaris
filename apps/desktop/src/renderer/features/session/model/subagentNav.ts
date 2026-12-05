/**
 * The Subagent list ↓ opens from an empty composer (ENG-1137), as pure state over the
 * roster's rows (`subagentRoster`): a filter typed into it, the highlighted row Output
 * previews, and follow mode, where the highlight stays on the newest running Subagent.
 */
import type { RosterRow } from "./subagents.ts";

export interface SubagentNav {
  /** Typed while the list is open; rows match on agent type, task or status. */
  readonly query: string;
  /** The row the user moved to; the first row when it's filtered out or gone. */
  readonly at: string | null;
  /** The highlight follows the newest running Subagent until the user moves it. */
  readonly follow: boolean;
}

export const openNav = (rows: ReadonlyArray<RosterRow>): SubagentNav => ({
  query: "",
  at: rows[0]?.id ?? null,
  follow: false,
});

/** The rows the filter keeps, in the roster's order. */
export const navRows = (
  rows: ReadonlyArray<RosterRow>,
  query: string
): ReadonlyArray<RosterRow> => {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);

  if (words.length === 0) return rows;

  return rows.filter((row) => {
    const text = `${row.agent} ${row.task} ${row.status}`.toLowerCase();

    return words.every((w) => text.includes(w));
  });
};

/** The Subagent follow mode shows: the one that started last of those still running. */
export const followTarget = (rows: ReadonlyArray<RosterRow>): RosterRow | null =>
  rows
    .filter((r) => r.working)
    .reduce<RosterRow | null>(
      (newest, r) => (newest === null || r.startedAt > newest.startedAt ? r : newest),
      null
    );

/** The row Output previews: the followed one, else the one moved to, else the first. */
export const highlighted = (nav: SubagentNav, rows: ReadonlyArray<RosterRow>): RosterRow | null => {
  const shown = navRows(rows, nav.query);
  const followed = nav.follow ? followTarget(shown) : null;

  return followed ?? shown.find((r) => r.id === nav.at) ?? shown[0] ?? null;
};

/** What a key does to the open list: it stays open, keeps the preview, or restores Output. */
export interface NavStep {
  readonly nav: SubagentNav;
  readonly outcome: "stay" | "keep" | "restore";
}

export interface NavKey {
  readonly key: string;
  readonly mod: boolean;
}

const moveTo = (nav: SubagentNav, row: RosterRow | undefined): NavStep => ({
  nav: row === undefined ? nav : { ...nav, at: row.id, follow: false },
  outcome: "stay",
});

const DIGIT = /^[1-9]$/;

/** The list's keys; null leaves the key to the browser. */
export const navKey = (
  nav: SubagentNav,
  rows: ReadonlyArray<RosterRow>,
  { key, mod }: NavKey
): NavStep | null => {
  if (mod) return null;
  const shown = navRows(rows, nav.query);
  const now = highlighted(nav, rows);
  const at = now === null ? -1 : shown.indexOf(now);

  if (key === "ArrowDown") return moveTo(nav, shown[Math.min(at + 1, shown.length - 1)]);

  if (key === "ArrowUp") return moveTo(nav, shown[Math.max(at - 1, 0)]);

  if (DIGIT.test(key)) return moveTo(nav, shown[Number(key) - 1]);

  if (key === "Tab") return { nav: { ...nav, follow: !nav.follow }, outcome: "stay" };

  if (key === "Enter") return { nav, outcome: now === null ? "restore" : "keep" };

  if (key === "Escape") return { nav, outcome: "restore" };

  if (key === "Backspace")
    return { nav: { ...nav, query: nav.query.slice(0, -1) }, outcome: "stay" };

  return key.length === 1 ? { nav: { ...nav, query: nav.query + key }, outcome: "stay" } : null;
};

/** ⌘[ / ⌘] in a Subagent tab: the previous or next Subagent in the roster, wrapping. */
export const cycleSubagent = (
  rows: ReadonlyArray<RosterRow>,
  id: string,
  by: 1 | -1
): RosterRow | null => {
  if (rows.length === 0) return null;
  const at = rows.findIndex((r) => r.id === id);

  if (at === -1) return rows[0] ?? null;

  return rows[(at + by + rows.length) % rows.length] ?? null;
};
