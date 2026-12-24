/**
 * Query ranking (ADR 0141): Needs You first, then each kind as a block, the kind with the best
 * match first, fuzzy-ranked inside. Matching is ported from `features/jump/ranking.ts`: a prefix
 * beats a word start beats scattered letters, every query word must match, the title outweighs
 * aliases.
 */
import { isNeedsYou, isWorkerSession } from "./sections.ts";
import type { DeadEndItem, MissionItem, ReviewItem } from "./types.ts";

/** Scattered letters only count for words this long; "po" must appear as written. */
export const SCATTERED_MIN = 3;

const ALIAS_WEIGHT = 0.6;

/** Most pull requests, files and findings a query lists, each: a Review can hold thousands. */
export const REVIEW_CAP = 5;

const isWordStart = (t: string, at: number) => at === 0 || /[\s/._\-·›]/.test(t.charAt(at - 1));

const subsequenceScore = (q: string, t: string): number | null => {
  let from = 0;
  let previous = -2;
  let score = 0;

  for (const ch of q) {
    const found = t.indexOf(ch, from);

    if (found === -1) return null;
    score += found === previous + 1 ? 4 : isWordStart(t, found) ? 3 : 1;
    previous = found;
    from = found + 1;
  }

  // Tighter matches rank higher; never above a real substring match.
  return Math.min(45, score * 2 - (previous - q.length) * 0.1);
};

/** How one query word fits one text; null when it doesn't. Higher is better. */
export const wordScore = (word: string, text: string, scattered = true): number | null => {
  const q = word.toLowerCase();
  const t = text.toLowerCase();

  if (q === "") return 0;
  const at = t.indexOf(q);

  if (at === 0) return 100 - Math.min(20, t.length - q.length) * 0.5;

  if (at > 0) return (isWordStart(t, at) ? 80 : 50) - Math.min(20, at) * 0.5;

  return scattered && q.length >= SCATTERED_MIN ? subsequenceScore(q, t) : null;
};

const words = (query: string) =>
  query
    .trim()
    .split(/\s+/)
    .filter((w) => w !== "");

/** The item's score for the whole query (every word must match); null when it doesn't. */
export const itemScore = (query: string, item: MissionItem): number | null => {
  let total = 0;

  for (const word of words(query)) {
    const title = wordScore(word, item.title);

    const alias = item.aliases.reduce<number | null>((best, a) => {
      const s = wordScore(word, a, false);

      return s === null ? best : Math.max(best ?? 0, s * ALIAS_WEIGHT);
    }, null);

    if (title === null && alias === null) return null;
    total += Math.max(title ?? 0, alias ?? 0);
  }

  return total;
};

/** Sessions and Leads are one kind to the user: the agent sessions. */
type Block = "sessions" | "places" | "review";

const blockOf = (item: MissionItem): Block | null => {
  if (item.kind === "session" || item.kind === "lead") return "sessions";

  if (item.kind === "review") return "review";

  return item.kind === "place" ? "places" : null;
};

const updatedAt = (item: MissionItem) =>
  item.kind === "session" ? Date.parse(item.updatedAt) || 0 : 0;

interface Scored {
  readonly item: MissionItem;
  readonly score: number;
  readonly block: Block;
}

const byScore = (a: Scored, b: Scored) =>
  b.score - a.score || updatedAt(b.item) - updatedAt(a.item);

/** The best `REVIEW_CAP` of each kind of Review row; every other row stays. */
const cappedReview = (sorted: ReadonlyArray<Scored>): ReadonlyArray<Scored> => {
  const shown: Record<ReviewItem["target"]["kind"], number> = { pull: 0, file: 0, finding: 0 };

  return sorted.filter(({ item }) => {
    if (item.kind !== "review") return true;
    shown[item.target.kind] += 1;

    return shown[item.target.kind] <= REVIEW_CAP;
  });
};

export const deadEnds = (query: string): ReadonlyArray<DeadEndItem> => {
  const q = query.trim();

  return [
    {
      kind: "dead-end",
      id: "dead-end:new-session",
      action: "new-session",
      query: q,
      title: `New session: ${q}`,
      aliases: [],
    },
    {
      kind: "dead-end",
      id: "dead-end:search-history",
      action: "search-history",
      query: q,
      title: `Search history for ${q}`,
      aliases: [],
    },
  ];
};

/**
 * Results for a non-empty query; a dead end returns the two dead-end items. `workers` are
 * Constellation workers' session ids, left out as in `buildSections`.
 */
export const rankQuery = (
  items: ReadonlyArray<MissionItem>,
  query: string,
  workers: ReadonlySet<string> = new Set()
): ReadonlyArray<MissionItem> => {
  if (words(query).length === 0) return [];

  const scored = items.flatMap((item): Array<Scored> => {
    if (isWorkerSession(item, workers)) return [];
    const block = blockOf(item);
    const score = block === null ? null : itemScore(query, item);

    return block === null || score === null ? [] : [{ item, score, block }];
  });

  if (scored.length === 0) return deadEnds(query);

  const urgent = scored.filter((s) => isNeedsYou(s.item)).toSorted(byScore);
  const rest = cappedReview(scored.filter((s) => !isNeedsYou(s.item)).toSorted(byScore));
  const blockOrder = [...new Set(rest.map((s) => s.block))];

  return [...urgent, ...blockOrder.flatMap((block) => rest.filter((s) => s.block === block))].map(
    (s) => s.item
  );
};

/** Where the query's words appear as written in `title`, as sorted, merged [start, end) spans. */
export const matchSpans = (
  query: string,
  title: string
): ReadonlyArray<readonly [number, number]> => {
  const t = title.toLowerCase();

  const spans = words(query.toLowerCase())
    .flatMap((word): Array<[number, number]> => {
      const at = t.indexOf(word);

      return at === -1 ? [] : [[at, at + word.length]];
    })
    .toSorted((a, b) => a[0] - b[0]);

  return spans.reduce<Array<[number, number]>>((out, span) => {
    const last = out.at(-1);

    if (last !== undefined && span[0] <= last[1]) last[1] = Math.max(last[1], span[1]);
    else out.push([...span]);

    return out;
  }, []);
};
