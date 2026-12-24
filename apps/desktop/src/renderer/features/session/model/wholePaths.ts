/**
 * Paths a one-word pattern can't read, where the output itself says where they start and end:
 * the file git names on its line (a bare filename, or one with spaces), and an absolute path
 * with spaces in quotes or brackets, or that tsc puts first. Anywhere else a space or a bare
 * filename is ambiguous and stays text. Pure.
 */

export interface WholePath {
  readonly start: number;
  /** As the output has it, with its `:line:column` or `(line,column)`. */
  readonly text: string;
}

/** Longer lines are minified code or data, not a tool naming a file. */
const MAX_LINE = 1000;

const WORDS = String.raw`[\w@.+-]+(?: [\w@.+-]+)*`;

const ROOTS = { posix: "~?/", windows: String.raw`~?/|[A-Za-z]:[\\/]` };

const placeAfter = String.raw`(?::\d{1,9}(?::\d{1,9})?|\(\d{1,9}(?:,\d{1,9})?\))?`;

const pathsOf = (separator: string, root: string) => ({
  /** The whole of what git names: anything with an extension. */
  named: new RegExp(`^(?:${root})?(?:${WORDS}${separator})*${WORDS}$`),
  /** Rooted, so a quoted sentence or relative command line isn't read as one path. */
  rooted: new RegExp(`^(?:${root})(?:${WORDS}${separator})*${WORDS}${placeAfter}$`),
});

const POSIX = pathsOf("/", ROOTS.posix);

const WINDOWS = pathsOf(String.raw`[\\/]`, ROOTS.windows);

/** `git status`, `git status --short`, `--name-status`, a commit's modes; a deleted file has none. */
const GIT_PREFIX =
  /^(?:\t(?:(?:modified|new file|copied|typechange|both modified|both added): +)?|(?=\S| \S)[ MTARCU?!]{2} |[MTA]\t| create mode \d{6} )/;

const DIFF_SIDE = /^(?:--- a|\+\+\+ b)\//;

/** ` src/a.ts | 12 +++---` in `git diff --stat`; `Bin` for a binary file. */
const STAT = /^ (\S+(?: \S+)*) +\| +(?:\d+(?: [+-]+)?|Bin .*)$/;

const TSC = /^([^():]+\(\d{1,9},\d{1,9}\)): (?:error|warning) TS\d/;

const ENCLOSED =
  /(?<!\w)(?:"([^"]+)"|'([^']+)'|`([^`]+)`|\(([^()]+(?:\(\d+(?:,\d+)?\))?)\))(?!\w)/g;

/** A file, then a space: two paths, or a command and its file, not one name. */
const TWO_THINGS = /\.[A-Za-z]\w{0,9} |[\\/]s?bin[\\/][^\\/ ]+ /;

/** The file git names on this line, its quotes off; null on any other line. */
const gitNames = (line: string): WholePath | null => {
  const stat = STAT.exec(line)?.[1];

  if (stat !== undefined) return { start: 1, text: stat };
  const prefix = (GIT_PREFIX.exec(line) ?? DIFF_SIDE.exec(line))?.[0];

  if (prefix === undefined) return null;
  // Git ends a diff header's path that has spaces with a tab.
  const rest = line.slice(prefix.length).replace(/[\t\r]$/, "");
  const quoted = /^"([^"\\]+)"$/.exec(rest)?.[1];

  return quoted === undefined
    ? { start: prefix.length, text: rest }
    : { start: prefix.length + 1, text: quoted };
};

function* onLine(line: string, windows: boolean): Generator<WholePath> {
  const { named, rooted } = windows ? WINDOWS : POSIX;
  const git = gitNames(line);

  // One word in a folder already reads as a path, a diff header's side and all.
  const plain = git !== null && !git.text.includes(" ") && /[\\/]/.test(line);

  if (git !== null && !plain && named.test(git.text)) {
    yield git;

    return;
  }

  const first = TSC.exec(line)?.[1];

  if (first?.includes(" ") === true && rooted.test(first) && !TWO_THINGS.test(first)) {
    yield { start: 0, text: first };

    return;
  }

  for (const match of line.matchAll(ENCLOSED)) {
    const text = match[1] ?? match[2] ?? match[3] ?? match[4] ?? "";

    if (text.includes(" ") && rooted.test(text) && !TWO_THINGS.test(text))
      yield { start: match.index + 1, text };
  }
}

/** Every such path in order. `text` may start or end inside a line, beside a URL. */
export function* wholePaths(text: string, windows: boolean): Generator<WholePath> {
  let at = 0;

  while (at < text.length) {
    const next = text.indexOf("\n", at);
    const end = next === -1 ? text.length : next;

    if (end - at <= MAX_LINE)
      for (const { start, text: path } of onLine(text.slice(at, end), windows))
        yield { start: at + start, text: path };
    at = end + 1;
  }
}
