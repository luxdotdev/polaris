/**
 * Markdown from text an agent or a Host wrote: escaped so it can't become an
 * image, a link or HTML (an image would load a URL as soon as it is shown).
 */
const SPECIAL = /[\\`*_{}[\]()#+\-.!|<>~&]/g;

/** One line of plain text: markdown escaped, newlines folded to spaces. */
export const plain = (text: string): string =>
  text.replaceAll(/\s*\n\s*/g, " ").replaceAll(SPECIAL, (char) => `\\${char}`);

/** A block quote of plain text, line by line. */
export const quote = (text: string): string =>
  text
    .split("\n")
    .map((line) => `> ${line.replaceAll(SPECIAL, (char) => `\\${char}`)}`)
    .join("\n");

/** A code block whose fence is longer than any run of backticks inside it. */
export const fence = (text: string): string => {
  let longest = 0;

  for (const [run] of text.matchAll(/`+/g)) longest = Math.max(longest, run.length);
  const ticks = "`".repeat(Math.max(3, longest + 1));

  return `${ticks}text\n${text}\n${ticks}`;
};

/** The code block's room beside a list; Raycast doesn't say that it wraps a longer line. */
const CODE_COLUMNS = 48;

const NBSP = "\u00A0";

/** Exact text that shows whole: a code block, or a quote that wraps where a line is too long for one. */
export const exact = (text: string): string => {
  const lines = text.split("\n");

  if (lines.every((line) => line.length <= CODE_COLUMNS)) return fence(text);

  return lines
    .map((line) => {
      const spaced = line.replaceAll(/^ | (?= )/g, NBSP).replaceAll(SPECIAL, (char) => `\\${char}`);

      return `> ${spaced.replaceAll("=", "\\=") || NBSP}`;
    })
    .join("\\\n");
};
