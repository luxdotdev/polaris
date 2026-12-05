/** BM25F over sections: each field's term frequency is weighted and length-normalised, then saturated once. */
import { type Field, type BundleJson, fieldNames } from "./bundle";
import { tokenize } from "./tokenize";

export type FieldText = Readonly<Record<Field, string>>;

type Index = BundleJson["index"];

export const defaultWeights: Readonly<Record<Field, number>> = {
  title: 2,
  heading: 5,
  keywords: 1,
  description: 0.5,
  body: 1,
};

export const defaultLengthNorm: Readonly<Record<Field, number>> = {
  title: 0.3,
  heading: 0.5,
  keywords: 0.3,
  description: 0.3,
  body: 0.5,
};

export type Tuning = {
  readonly weights: Readonly<Record<Field, number>>;
  readonly lengthNorm: Readonly<Record<Field, number>>;
  readonly k1: number;
};

const defaultTuning: Tuning = { weights: defaultWeights, lengthNorm: defaultLengthNorm, k1: 2 };

export function buildIndex(sections: readonly FieldText[]): Index {
  const lengths = fieldNames.map(() => sections.map(() => 0));
  const postings: Record<string, number[]> = {};

  sections.forEach((section, id) => {
    fieldNames.forEach((field, f) => {
      const counts = new Map<string, number>();
      const tokens = tokenize(section[field]);

      lengths[f]![id] = tokens.length;

      for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);

      for (const [term, tf] of counts) (postings[term] ??= []).push(id, f, tf);
    });
  });

  return { lengths, postings };
}

export type Scorer = (terms: ReadonlyMap<string, number>) => Map<number, number>;

/** A scorer over a built index; each query term carries a weight (1 for the user's words, less for synonyms). */
export function scorer(index: Index, tuning: Tuning = defaultTuning): Scorer {
  const { weights, lengthNorm, k1 } = tuning;
  const count = index.lengths[0]?.length ?? 0;

  const averages = index.lengths.map(
    (lengths) => lengths.reduce((sum, length) => sum + length, 0) / Math.max(1, lengths.length)
  );

  const docFrequency = (list: readonly number[]): number => {
    const ids = new Set<number>();

    for (let i = 0; i < list.length; i += 3) ids.add(list[i]!);

    return ids.size;
  };

  return (terms) => {
    const scores = new Map<number, number>();

    for (const [term, termWeight] of terms) {
      const list = index.postings[term];

      if (list === undefined) continue;
      const df = docFrequency(list);
      const idf = Math.log(1 + (count - df + 0.5) / (df + 0.5));
      const tfs = new Map<number, number>();

      for (let i = 0; i < list.length; i += 3) {
        const id = list[i]!;
        const field = fieldNames[list[i + 1]!]!;
        const f = list[i + 1]!;
        const b = lengthNorm[field];
        const norm = 1 - b + (b * index.lengths[f]![id]!) / Math.max(1, averages[f]!);

        tfs.set(id, (tfs.get(id) ?? 0) + (weights[field] * list[i + 2]!) / norm);
      }

      for (const [id, tf] of tfs)
        scores.set(id, (scores.get(id) ?? 0) + termWeight * idf * (tf / (k1 + tf)));
    }

    return scores;
  };
}
