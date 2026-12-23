/** Shapes a backtracking pattern would take quadratic time over, by the name the guard reports. */
export const PROSE_LINEAR_CASES: ReadonlyArray<readonly [string, (size: number) => string]> = [
  ["a slash-free run", (size) => "a".repeat(size)],
  ["a run of dots", (size) => "a.".repeat(size / 2)],
  ["a run of dotted names", (size) => "ab.".repeat(size / 3)],
  ["a run of slashes", (size) => "a/".repeat(size / 2)],
  ["trailing punctuation", (size) => `${"x".repeat(size / 2)}${",".repeat(size / 2)}y`],
];
