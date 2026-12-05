/** Words users say for the docs' words: the glossary's _Avoid_ lists, plus everyday words for devices and alerts. */
import { type Stemmer, tokenize } from "./tokenize";

/** Informal words for things every page names formally; each maps to the docs' word. */
const everyday = {
  phone: ["mobile"],
  iphone: ["mobile"],
  android: ["mobile"],
  laptop: ["mac"],
  macbook: ["mac"],
  bot: ["agent"],
  vm: ["host"],
  directory: ["workspace"],
  codebase: ["workspace"],
  alert: ["notification"],
  buzz: ["notification"],
  ping: ["notification"],
  config: ["settings"],
  configuration: ["settings"],
  options: ["settings"],
  hotkey: ["shortcut"],
  keybinding: ["shortcut"],
  crash: ["failed"],
  cap: ["limit"],
  wipe: ["uninstall"],
  erase: ["uninstall"],
} satisfies Record<string, readonly string[]>;

export type SynonymTable = Readonly<Record<string, readonly string[]>>;

/** Splits on commas outside parentheses. */
function items(line: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = "";

  for (const char of line) {
    if (char === "(") depth++;

    if (char === ")") depth--;

    if (char === "," && depth === 0) {
      out.push(current);
      current = "";
    } else current += char;
  }

  return [...out, current];
}

/**
 * Each glossary term's _Avoid_ words, mapped to the term. An item qualified "(that is …)" names another
 * term's word and is skipped; other parentheticals are dropped.
 */
export function glossaryPairs(glossary: string): Array<readonly [string, string]> {
  const found: Array<readonly [string, string]> = [];
  let term: string | undefined;

  for (const line of glossary.split("\n")) {
    const heading = /^\*\*(.+?)\*\*:/.exec(line);

    if (heading) term = heading[1];

    if (!line.startsWith("_Avoid_:") || term === undefined) continue;

    for (const raw of items(line.slice("_Avoid_:".length))) {
      if (/\(that is/i.test(raw)) continue;

      const word = raw
        .replaceAll(/\([^)]*\)/g, "")
        .replace(/^\s*or\s+/i, "")
        .trim();

      if (word !== "" && word.split(/\s+/).length <= 3) found.push([word, term]);
    }
  }

  return found;
}

/** The table search reads: stemmed phrase to stemmed expansions, from the glossary and the everyday words. */
export function synonymTable(glossary: string, stem?: Stemmer) {
  const table = new Map<string, string[]>();

  const everydayPairs = Object.entries(everyday).flatMap(([word, targets]) =>
    targets.map((target) => [word, target] as const)
  );

  for (const [word, target] of [...glossaryPairs(glossary), ...everydayPairs]) {
    const key = tokenize(word, stem).join(" ");
    const value = tokenize(target, stem).join(" ");

    if (key === "" || value === "" || key === value) continue;
    const list = table.get(key) ?? [];

    if (!list.includes(value)) table.set(key, [...list, value]);
  }

  return Object.fromEntries(table);
}
