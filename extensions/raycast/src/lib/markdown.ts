/**
 * Markdown from text an agent or a Host wrote: escaped so it can't become an
 * image, a link or HTML (an image would load a URL as soon as it is shown).
 */
const SPECIAL = /[\\`*_{}[\]()#+\-.!|<>~&$]/g;

/** Raycast reads `\(…\)`, `\[…\]` and `$$…$$` as LaTeX, so these are entities, not backslash escapes. */
const LATEX = new Set("\\()[]$");

const escaped = (text: string) =>
  text.replaceAll(SPECIAL, (char) => (LATEX.has(char) ? `&#${char.charCodeAt(0)};` : `\\${char}`));

/** One line of plain text: markdown escaped, newlines folded to spaces. */
export const plain = (text: string): string => escaped(text.replaceAll(/\s*\n\s*/g, " "));

/** A block quote of plain text, line by line. */
export const quote = (text: string): string =>
  text
    .split("\n")
    .map((line) => `> ${escaped(line)}`)
    .join("\n");

/** A code block whose fence is longer than any run of backticks inside it. */
export const fence = (text: string): string => {
  let longest = 0;

  for (const [run] of text.matchAll(/`+/g)) longest = Math.max(longest, run.length);
  const ticks = "`".repeat(Math.max(3, longest + 1));

  return `${ticks}text\n${text}\n${ticks}`;
};

/** The code block's room beside a list; Raycast doesn't say whether it wraps a longer line. */
const CODE_COLUMNS = 48;

/** Ends each piece of a line `exact` broke, so a break isn't read as the text's own newline. */
export const WRAPPED = "↩";

const columnsOf = (char: string) => (/[ -~]/.test(char) ? 1 : 2);

const wrapped = (line: string): string => {
  let out = "";
  let used = 0;

  for (const char of line) {
    const columns = columnsOf(char);

    if (used + columns > CODE_COLUMNS) {
      out += `${WRAPPED}\n`;
      used = 0;
    }

    out += char;
    used += columns;
  }

  return out;
};

/** Exact text in a code block that shows all of it, longer lines broken after `WRAPPED`. */
export const exact = (text: string): string => fence(text.split("\n").map(wrapped).join("\n"));
