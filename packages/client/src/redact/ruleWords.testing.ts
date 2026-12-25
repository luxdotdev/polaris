/** Inputs for the linear guard, built from the words of every pattern in the redactor's own source. */
import { readdirSync, readFileSync } from "node:fs";

const directory = new URL(".", import.meta.url);

/** The redactor's modules: a new one is read without being listed here. */
const sources = (): ReadonlyArray<string> =>
  readdirSync(directory)
    .filter((name) => name.endsWith(".ts") && !/\.(?:test|testing)\.ts$/.test(name))
    .toSorted()
    .map((name) => readFileSync(new URL(name, directory), "utf8"));

// A regex literal, a raw template or a string: where a rule keeps its words.
const literal =
  /(?<=[=(,:?[&|!]\s*)\/(?![*/])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\/[a-z]*|String\.raw`(?:\\[^]|[^`\\])*`|"(?:\\.|[^"\\\n])*"/g;

// Escapes and named groups are syntax: `\w`, `\u0022`, `(?<label>`.
const syntax = /\\(?:u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|k<\w+>|.)|\(\?<\w+>|\$\{[^}]*\}|\{[\d,]+\}/g;

const comments = /\/\*[^]*?\*\/|(?<=^|\s)\/\/.*$/gm;

const wordsOf = (pattern: string): ReadonlyArray<string> => [
  ...new Set(
    pattern
      .replace(syntax, " ")
      .replace(/\[[^\]]*\]/g, " ")
      .match(/[A-Za-z][A-Za-z0-9_]+/g) ?? []
  ),
];

/** Every pattern's words, in the order it holds them. */
export const ruleWords = (texts = sources()): ReadonlyArray<ReadonlyArray<string>> =>
  texts
    .flatMap((text) => text.replace(comments, "").match(literal) ?? [])
    .map(wordsOf)
    .filter((words) => words.length > 0);

// How a tool name, a flag, a key or a tag is written, each ready to be repeated.
const spellings: ReadonlyArray<(word: string) => string> = [
  (word) => `${word} `,
  (word) => ` -${word}`,
  (word) => ` --${word}`,
  (word) => `${word}=`,
  (word) => `${word}: `,
  (word) => `"${word}":`,
  (word) => `"${word}", `,
  (word) => `${word}("`,
  (word) => `<${word} `,
  (word) => `${word}/`,
  (word) => `${word}://`,
  (word) => `${word}\n`,
  (word) => `;${word} $(`,
  (word) => `\`${word}' `,
];

export type RuleInput = { readonly head: string; readonly unit: string };

/** Each word in each shape, after its pattern's first word, and each two words that stand side by side. */
export const ruleInputs = (rules = ruleWords()): ReadonlyArray<RuleInput> => {
  const inputs = new Map<string, RuleInput>();

  const add = (head: string, unit: string) => {
    if (!inputs.has(unit)) inputs.set(unit, { head, unit });
  };

  for (const words of rules) {
    words.forEach((word, index) => {
      const next = words[index + 1];

      for (const spell of spellings) add(`${words[0]} `, spell(word));

      if (next !== undefined) {
        add("", `${word} ${next} `);
        add("", `${word} -${next} `);
      }
    });
  }

  return [...inputs.values()];
};

export const ruleText = ({ head, unit }: RuleInput, size: number): string =>
  head + unit.repeat(Math.ceil(size / unit.length));
