import type { FigFilterStrategy } from "./figTypes.ts";
import type { Suggestion, SuggestionKind } from "./types.ts";

export interface RawCandidate {
  readonly name: string;
  readonly displayName: string;
  readonly insertValue: string;
  readonly description?: string;
  readonly kind: SuggestionKind;
  readonly priority: number;
  readonly hidden?: boolean;
  readonly isDangerous?: boolean;
  readonly deprecated?: boolean;
  readonly replaceStart: number;
  readonly replaceEnd: number;
  readonly query: string;
  readonly filterStrategy?: FigFilterStrategy;
}

export interface MatchScore {
  readonly score: number;
  readonly indices: ReadonlyArray<number>;
}

const KIND_TIE_BREAK: Readonly<Record<SuggestionKind, number>> = {
  subcommand: 20,
  arg: 16,
  file: 14,
  folder: 14,
  special: 12,
  shortcut: 10,
  option: 6,
};

const isWordBoundary = (text: string, index: number): boolean => {
  if (index === 0) return true;

  const prev = text[index - 1] ?? "";
  const curr = text[index] ?? "";

  if (
    prev === "-" ||
    prev === "_" ||
    prev === "/" ||
    prev === "." ||
    prev === ":" ||
    prev === " "
  ) {
    return true;
  }

  return prev >= "a" && prev <= "z" && curr >= "A" && curr <= "Z";
};

const prefixMatchScore = (candidate: string, query: string): MatchScore => {
  const indices: Array<number> = [];

  for (let i = 0; i < query.length; i++) indices.push(i);

  const exactCase = candidate.startsWith(query);

  if (candidate.length === query.length) {
    return { score: exactCase ? 1050 : 1000, indices };
  }

  const lengthPenalty = Math.min(80, (candidate.length - query.length) * 2);

  return { score: (exactCase ? 840 : 800) - lengthPenalty, indices };
};

const fuzzySubsequenceScore = (
  candidate: string,
  candidateLower: string,
  queryLower: string
): MatchScore | null => {
  const indices: Array<number> = [];
  let qi = 0;
  let score = 400;
  let consecutive = 0;
  let lastMatch = -1;

  for (let ci = 0; ci < candidateLower.length && qi < queryLower.length; ci++) {
    if (candidateLower[ci] !== queryLower[qi]) continue;

    indices.push(ci);

    if (lastMatch === ci - 1) {
      consecutive += 1;
      score += 24 + consecutive * 6;
    } else {
      consecutive = 0;

      if (lastMatch >= 0) score -= Math.min(20, (ci - lastMatch - 1) * 3);
    }

    if (isWordBoundary(candidate, ci)) score += 32;

    if (ci === 0) score += 28;

    lastMatch = ci;
    qi += 1;
  }

  if (qi < queryLower.length) return null;

  score -= Math.min(80, (candidate.length - queryLower.length) * 2);

  return { score, indices };
};

/**
 * Score how well `candidate` matches `query`. Returns `null` when it does not match.
 * Exact matches rank above prefix matches, which rank above fuzzy subsequence matches.
 */
export const scoreMatch = (
  candidate: string,
  query: string,
  strategy: FigFilterStrategy = "default"
): MatchScore | null => {
  if (query.length === 0) return { score: 100, indices: [] };

  const candidateLower = candidate.toLowerCase();
  const queryLower = query.toLowerCase();

  if (candidateLower.startsWith(queryLower)) {
    return prefixMatchScore(candidate, query);
  }

  if (strategy === "prefix") return null;

  return fuzzySubsequenceScore(candidate, candidateLower, queryLower);
};

const shouldKeepOption = (candidate: RawCandidate): boolean => {
  if (candidate.kind !== "option") return true;

  if (candidate.query.length === 0) return true;

  return candidate.query.startsWith("-");
};

const dedupKey = (item: Suggestion): string => `${item.kind}:${item.insertValue}`;

const compareSuggestions = (a: Suggestion, b: Suggestion): number => {
  if (b.score !== a.score) return b.score - a.score;

  if (b.priority !== a.priority) return b.priority - a.priority;

  return a.name.localeCompare(b.name);
};

interface MutableSuggestion {
  name: string;
  displayName: string;
  insertValue: string;
  kind: SuggestionKind;
  priority: number;
  score: number;
  replaceStart: number;
  replaceEnd: number;
  description?: string;
  isDangerous?: boolean;
  deprecated?: boolean;
  matchIndices?: ReadonlyArray<number>;
}

const scoreCandidate = (candidate: RawCandidate): Suggestion | null => {
  if (!shouldKeepOption(candidate)) return null;

  if (candidate.hidden && candidate.name !== candidate.query) return null;

  const match = scoreMatch(candidate.name, candidate.query, candidate.filterStrategy);

  if (match === null) return null;

  const totalScore = match.score + candidate.priority + KIND_TIE_BREAK[candidate.kind];

  const suggestion: MutableSuggestion = {
    name: candidate.name,
    displayName: candidate.displayName,
    insertValue: candidate.insertValue,
    kind: candidate.kind,
    priority: candidate.priority,
    score: totalScore,
    replaceStart: candidate.replaceStart,
    replaceEnd: candidate.replaceEnd,
  };

  if (candidate.description !== undefined) suggestion.description = candidate.description;

  if (candidate.isDangerous) suggestion.isDangerous = true;

  if (candidate.deprecated) suggestion.deprecated = true;

  if (match.indices.length > 0) suggestion.matchIndices = match.indices;

  return suggestion;
};

/**
 * Filter, score, deduplicate and sort candidate completions.
 */
export const rankSuggestions = (
  candidates: ReadonlyArray<RawCandidate>,
  maxSuggestions?: number
): ReadonlyArray<Suggestion> => {
  const best = new Map<string, Suggestion>();

  for (const candidate of candidates) {
    const suggestion = scoreCandidate(candidate);

    if (suggestion === null) continue;

    const key = dedupKey(suggestion);
    const existing = best.get(key);

    if (existing === undefined || suggestion.score > existing.score) {
      best.set(key, suggestion);
    }
  }

  const ranked = [...best.values()].sort(compareSuggestions);

  return maxSuggestions !== undefined ? ranked.slice(0, maxSuggestions) : ranked;
};
