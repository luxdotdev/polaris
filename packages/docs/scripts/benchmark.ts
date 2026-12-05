/** Scores the search on the benchmark's halves and the fresh set, once per step of the ranking, and prints a table. */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type Tuning, defaultTuning } from "../src/bm25";
import { assemble, readPages, siteOrigin } from "../src/build";
import { fromJson, search } from "../src/index";
import { porterStem } from "../src/porter";
import { type Question, questions } from "../src/questions";
import { freshQuestions } from "../src/questions-fresh";
import type { Stemmer } from "../src/tokenize";

const root = join(import.meta.dirname, "../../..");

const pages = await readPages(join(root, "apps/site/content/docs"), siteOrigin);

const glossary = await readFile(join(root, "CONTEXT.md"), "utf8");

/** The first round's suffix rules, kept here only as the baseline. */
const lightStem: Stemmer = (word) => {
  if (word.length > 4 && word.endsWith("ies")) return `${word.slice(0, -3)}y`;

  if (word.length > 5 && word.endsWith("ing")) return word.slice(0, -3);

  if (word.length > 4 && word.endsWith("ed")) return word.slice(0, -2);

  if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);

  return word;
};

type Step = {
  readonly name: string;
  readonly tuning: Tuning;
  readonly synonyms: boolean;
  readonly share?: number;
};

const firstRound = {
  ...defaultTuning,
  stem: lightStem,
  weights: { ...defaultTuning.weights, pairs: 0 },
  introBoost: 1,
};

const porter = { ...firstRound, stem: porterStem };

const weakPage = {
  ...porter,
  weights: { ...porter.weights, title: 1, keywords: 0.7, description: 0.3 },
};

const intro = { ...weakPage, introBoost: 1.2 };

const bigram = { ...porter, weights: { ...porter.weights, pairs: 0.3 } };

const steps: readonly Step[] = [
  { name: "plain BM25 (first-round stems, no synonyms)", tuning: firstRound, synonyms: false },
  { name: "+ Porter stemmer", tuning: porter, synonyms: false },
  { name: "+ glossary and everyday synonyms", tuning: porter, synonyms: true },
  { name: "+ weaker page fields", tuning: weakPage, synonyms: true },
  { name: "+ intro boost", tuning: intro, synonyms: true },
  { name: "+ bigram field (0.3), page fields and intro as before", tuning: bigram, synonyms: true },
  { name: "shipped defaults", tuning: defaultTuning, synonyms: true },
];

const sets = {
  tune: questions.filter((_, i) => i % 2 === 0),
  check: questions.filter((_, i) => i % 2 === 1),
  fresh: freshQuestions,
  all87: questions,
} satisfies Record<string, readonly Question[]>;

function score(step: Step, set: readonly Question[]): string {
  const parts = assemble(pages, glossary, step.tuning.stem, step.share);
  const json = { format: 2 as const, version: "", commit: "", origin: siteOrigin, pages, ...parts };
  const bundle = fromJson(step.synonyms ? json : { ...json, synonyms: {} }, step.tuning);
  let hits = 0;
  let reciprocal = 0;

  for (const q of set) {
    const keys = search(bundle, q.question, { limit: 10 }).map((r) => `${r.slug}#${r.anchor}`);
    const rank = keys.findIndex((key) => q.answers.includes(key)) + 1;

    if (rank >= 1 && rank <= 3) hits++;

    if (rank > 0) reciprocal += 1 / rank;
  }

  return `${(hits / set.length).toFixed(3)} / ${(reciprocal / set.length).toFixed(3)}`;
}

console.log(`| Step | ${Object.keys(sets).join(" | ")} |`);

console.log(
  `|---|${Object.keys(sets)
    .map(() => "---")
    .join("|")}|`
);

for (const step of steps)
  console.log(
    `| ${step.name} | ${Object.values(sets)
      .map((set) => score(step, set))
      .join(" | ")} |`
  );
