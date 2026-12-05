/** The Porter stemmer (M. F. Porter, "An algorithm for suffix stripping", 1980), for lowercase ASCII words. */

const isConsonantAt = (word: string, i: number): boolean => {
  const c = word[i];

  if (c === "a" || c === "e" || c === "i" || c === "o" || c === "u") return false;

  if (c === "y") return i === 0 || !isConsonantAt(word, i - 1);

  return true;
};

/** m in [C](VC)^m[V]: the number of vowel-consonant runs in `stem`. */
function measure(stem: string): number {
  let count = 0;
  let i = 0;

  while (i < stem.length && isConsonantAt(stem, i)) i++;

  while (i < stem.length) {
    while (i < stem.length && !isConsonantAt(stem, i)) i++;

    if (i >= stem.length) break;

    while (i < stem.length && isConsonantAt(stem, i)) i++;
    count++;
  }

  return count;
}

function hasVowel(stem: string): boolean {
  for (let i = 0; i < stem.length; i++) if (!isConsonantAt(stem, i)) return true;

  return false;
}

const endsDoubleConsonant = (word: string): boolean =>
  word.length >= 2 && word.at(-1) === word.at(-2) && isConsonantAt(word, word.length - 1);

/** *o: ends consonant-vowel-consonant, the last not w, x or y. */
function endsCvc(word: string): boolean {
  const n = word.length;

  if (n < 3) return false;
  const last = word[n - 1] ?? "";

  return (
    isConsonantAt(word, n - 1) &&
    !isConsonantAt(word, n - 2) &&
    isConsonantAt(word, n - 3) &&
    !"wxy".includes(last)
  );
}

type Rule = readonly [suffix: string, replacement: string];

/** Replaces the first matching suffix when the remaining stem's measure passes; stops at the first suffix match. */
function replaceSuffix(word: string, rules: readonly Rule[], minMeasure: number): string {
  for (const [suffix, replacement] of rules) {
    if (!word.endsWith(suffix)) continue;
    const stem = word.slice(0, -suffix.length);

    return measure(stem) > minMeasure ? stem + replacement : word;
  }

  return word;
}

function step1a(word: string): string {
  if (word.endsWith("sses")) return word.slice(0, -2);

  if (word.endsWith("ies")) return word.slice(0, -2);

  if (word.endsWith("ss")) return word;

  if (word.endsWith("s")) return word.slice(0, -1);

  return word;
}

function step1bTidy(stem: string): string {
  if (stem.endsWith("at") || stem.endsWith("bl") || stem.endsWith("iz")) return `${stem}e`;

  if (endsDoubleConsonant(stem) && !/[lsz]$/.test(stem)) return stem.slice(0, -1);

  if (measure(stem) === 1 && endsCvc(stem)) return `${stem}e`;

  return stem;
}

function step1b(word: string): string {
  if (word.endsWith("eed")) return measure(word.slice(0, -3)) > 0 ? word.slice(0, -1) : word;

  for (const suffix of ["ed", "ing"]) {
    if (!word.endsWith(suffix)) continue;
    const stem = word.slice(0, -suffix.length);

    return hasVowel(stem) ? step1bTidy(stem) : word;
  }

  return word;
}

function step1c(word: string): string {
  return word.endsWith("y") && hasVowel(word.slice(0, -1)) ? `${word.slice(0, -1)}i` : word;
}

const step2Rules: readonly Rule[] = [
  ["ational", "ate"],
  ["tional", "tion"],
  ["enci", "ence"],
  ["anci", "ance"],
  ["izer", "ize"],
  ["abli", "able"],
  ["alli", "al"],
  ["entli", "ent"],
  ["eli", "e"],
  ["ousli", "ous"],
  ["ization", "ize"],
  ["ation", "ate"],
  ["ator", "ate"],
  ["alism", "al"],
  ["iveness", "ive"],
  ["fulness", "ful"],
  ["ousness", "ous"],
  ["aliti", "al"],
  ["iviti", "ive"],
  ["biliti", "ble"],
];

const step3Rules: readonly Rule[] = [
  ["icate", "ic"],
  ["ative", ""],
  ["alize", "al"],
  ["iciti", "ic"],
  ["ical", "ic"],
  ["ful", ""],
  ["ness", ""],
];

const step4Suffixes = [
  "al",
  "ance",
  "ence",
  "er",
  "ic",
  "able",
  "ible",
  "ant",
  "ement",
  "ment",
  "ent",
  "ion",
  "ou",
  "ism",
  "ate",
  "iti",
  "ous",
  "ive",
  "ize",
];

/** Longest suffix first, so "ement" wins over "ment" and "ent". */
const step4Rules: readonly Rule[] = step4Suffixes
  .toSorted((a, b) => b.length - a.length)
  .map((suffix) => [suffix, ""] as const);

function step4(word: string): string {
  for (const [suffix] of step4Rules) {
    if (!word.endsWith(suffix)) continue;
    const stem = word.slice(0, -suffix.length);

    if (suffix === "ion" && !/[st]$/.test(stem)) return word;

    return measure(stem) > 1 ? stem : word;
  }

  return word;
}

function step5(word: string): string {
  let result = word;

  if (result.endsWith("e")) {
    const stem = result.slice(0, -1);
    const m = measure(stem);

    if (m > 1 || (m === 1 && !endsCvc(stem))) result = stem;
  }

  if (measure(result) > 1 && endsDoubleConsonant(result) && result.endsWith("l"))
    result = result.slice(0, -1);

  return result;
}

/** The Porter stem of a lowercase word; words of two letters or fewer, or with non-ASCII letters, are kept. */
export function porterStem(word: string): string {
  if (word.length <= 2 || !/^[a-z]+$/.test(word)) return word;
  let result = step1c(step1b(step1a(word)));

  result = replaceSuffix(result, step2Rules, 0);
  result = replaceSuffix(result, step3Rules, 0);

  return step5(step4(result));
}
