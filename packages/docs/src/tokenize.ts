/** The search's words: lowercase, split on anything but letters and digits, stop words dropped, then stemmed. */
import { porterStem } from "./porter";

const stopWords = new Set(
  (
    "a an and are as at be but by can do does for from get got had has have how i if in into is it its " +
    "me my of on or so than that the then there these this to too was we were what when where which " +
    "who why will with would you your am did doing just about any some own our us"
  ).split(" ")
);

export type Stemmer = (word: string) => string;

/** Lowercase words with stop words dropped, before stemming. */
export function words(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 1 && !stopWords.has(word));
}

export function tokenize(text: string, stem: Stemmer = porterStem): string[] {
  return words(text).map(stem);
}

/** Adjacent token pairs, as "a b" terms. */
export function pairs(tokens: readonly string[]): string[] {
  return tokens.slice(1).map((token, i) => `${tokens[i] ?? ""} ${token}`);
}
