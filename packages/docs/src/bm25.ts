/** BM25F over sections: each field's term frequency is weighted and length-normalised, then saturated once. */
import { type BundleJson, type Field, fieldNames } from "./bundle";
import { porterStem } from "./porter";
import { type Stemmer, pairs, tokenize } from "./tokenize";

/** A section's text per field; `pairs` is derived from heading and body. */
export type FieldText = Readonly<Record<Exclude<Field, "pairs">, string>>;

type Index = BundleJson["index"];

export type Tuning = {
  readonly stem: Stemmer;
  readonly weights: Readonly<Record<Field, number>>;
  readonly lengthNorm: Readonly<Record<Field, number>>;
  readonly k1: number;
  /** Weight of a synonym's terms against the user's own words. */
  readonly synonymWeight: number;
  /** Multiplies the score of a page's opening section. */
  readonly introBoost: number;
};

export const defaultTuning: Tuning = {
  stem: porterStem,
  weights: { title: 2, heading: 5, keywords: 1, description: 0.5, body: 1, pairs: 0.3 },
  lengthNorm: { title: 0.3, heading: 0.5, keywords: 0.3, description: 0.3, body: 0.75, pairs: 0.5 },
  k1: 2,
  synonymWeight: 1,
  introBoost: 1,
};

function fieldTokens(section: FieldText, stem: Stemmer): string[][] {
  const heading = tokenize(section.heading, stem);
  const body = tokenize(section.body, stem);

  return fieldNames.map((field) =>
    field === "pairs" ? pairs([...heading, ...body]) : tokenize(section[field], stem)
  );
}

export function buildIndex(sections: readonly FieldText[], stem: Stemmer = porterStem): Index {
  const lengths = fieldNames.map(() => sections.map(() => 0));
  const postings: Record<string, number[]> = {};

  sections.forEach((section, id) => {
    fieldTokens(section, stem).forEach((tokens, f) => {
      const counts = new Map<string, number>();

      lengths[f]![id] = tokens.length;

      for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);

      for (const [term, tf] of counts) (postings[term] ??= []).push(id, f, tf);
    });
  });

  return { lengths, postings };
}

export type Scorer = (terms: ReadonlyMap<string, number>) => Map<number, number>;

function documentFrequency(list: readonly number[]): number {
  const ids = new Set<number>();

  for (let i = 0; i < list.length; i += 3) ids.add(list[i]!);

  return ids.size;
}

/** A scorer over a built index; each query term carries a weight (1 for the user's words). */
export function scorer(index: Index, tuning: Tuning = defaultTuning): Scorer {
  const { weights, lengthNorm, k1 } = tuning;
  const count = index.lengths[0]?.length ?? 0;

  const averages = index.lengths.map(
    (lengths) => lengths.reduce((sum, length) => sum + length, 0) / Math.max(1, lengths.length)
  );

  const termFrequencies = (list: readonly number[]): Map<number, number> => {
    const tfs = new Map<number, number>();

    for (let i = 0; i < list.length; i += 3) {
      const id = list[i]!;
      const f = list[i + 1]!;
      const field = fieldNames[f]!;
      const b = lengthNorm[field];
      const norm = 1 - b + (b * index.lengths[f]![id]!) / Math.max(1, averages[f]!);

      tfs.set(id, (tfs.get(id) ?? 0) + (weights[field] * list[i + 2]!) / norm);
    }

    return tfs;
  };

  return (terms) => {
    const scores = new Map<number, number>();

    for (const [term, termWeight] of terms) {
      const list = index.postings[term];

      if (list === undefined) continue;
      const df = documentFrequency(list);
      const idf = Math.log(1 + (count - df + 0.5) / (df + 0.5));

      for (const [id, tf] of termFrequencies(list))
        scores.set(id, (scores.get(id) ?? 0) + termWeight * idf * (tf / (k1 + tf)));
    }

    return scores;
  };
}
