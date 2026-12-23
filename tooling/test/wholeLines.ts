import { readFileSync } from "node:fs";

/**
 * The non-empty lines of a log another process may still be writing. A line not yet ended by a
 * newline can be half there, so it isn't returned until it is whole.
 */
export const wholeLines = (path: string): Array<string> => {
  const text = readFileSync(path, "utf8");

  return text
    .slice(0, text.lastIndexOf("\n") + 1)
    .split("\n")
    .filter((line) => line !== "");
};
