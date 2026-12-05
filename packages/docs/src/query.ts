/** A query as weighted terms: the user's stemmed words and their adjacent pairs, then synonyms of any 1–3 word run. */
import { type Tuning, defaultTuning } from "./bm25";
import type { SynonymTable } from "./synonyms";
import { pairs, tokenize } from "./tokenize";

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
    for (const expansion of synonyms[run] ?? []) {
      const words = expansion.split(" ");

      for (const word of words) add(word, tuning.synonymWeight);

      if (tuning.weights.pairs > 0)
        for (const pair of pairs(words)) add(pair, tuning.synonymWeight);
    }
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

  if (tuning.weights.pairs > 0) for (const pair of pairs(tokens)) add(pair, 1);
  addSynonyms(tokens, synonyms, tuning, add);

  return terms;
}
