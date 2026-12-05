/** A query as weighted terms: the user's stemmed words, then the synonyms of any run of 1–3 of them. */
import { type Tuning, defaultTuning } from "./bm25";
import type { SynonymTable } from "./synonyms";
import { tokenize } from "./tokenize";

function runs(tokens: readonly string[]): string[] {
  return [1, 2, 3].flatMap((n) =>
    tokens
      .slice(0, Math.max(0, tokens.length - n + 1))
      .map((_, i) => tokens.slice(i, i + n).join(" "))
  );
}

type Add = (term: string, weight: number) => void;

function addSynonyms(tokens: readonly string[], synonyms: SynonymTable, tuning: Tuning, add: Add) {
  for (const run of runs(tokens)) {
    for (const expansion of synonyms[run] ?? [])
      for (const word of expansion.split(" ")) add(word, tuning.synonymWeight);
  }
}

export function queryTerms(
  query: string,
  synonyms: SynonymTable,
  tuning: Tuning = defaultTuning
): Map<string, number> {
  const tokens = tokenize(query, tuning.stem);
  const terms = new Map<string, number>();

  const add: Add = (term, weight) => {
    if (!terms.has(term)) terms.set(term, weight);
  };

  for (const token of tokens) add(token, 1);

  addSynonyms(tokens, synonyms, tuning, add);

  return terms;
}
