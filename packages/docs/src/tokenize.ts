/** The search's words: lowercase, split on anything but letters and digits, stop words dropped, light stemming. */
const stopWords = new Set(
  (
    "a an and are as at be but by can do does for from get got had has have how i if in into is it its " +
    "me my of on or so than that the then there these this to too was we were what when where which " +
    "who why will with would you your am did doing just about any some there own our us"
  ).split(" ")
);

function stripEnding(word: string): string {
  if (word.length > 4 && word.endsWith("ies")) return `${word.slice(0, -3)}y`;

  if (word.length > 5 && word.endsWith("ing")) return word.slice(0, -3);

  if (word.length > 4 && word.endsWith("ed")) return word.slice(0, -2);

  if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);

  return word;
}

/** Strips a plural or verb ending, then a final "e" or "al", so "approve", "approved" and "approvals" meet. */
export function stem(word: string): string {
  const base = stripEnding(word);

  if (base.length > 6 && base.endsWith("al")) return base.slice(0, -2);

  if (base.length > 4 && base.endsWith("e")) return base.slice(0, -1);

  return base;
}

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "" && !stopWords.has(word))
    .map(stem);
}
