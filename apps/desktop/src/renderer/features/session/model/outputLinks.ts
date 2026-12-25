/**
 * The links in a command's output: web URLs and file paths, as compilers, tests, grep and git
 * print them. Output is untrusted: only what `externalUrl` accepts is a URL link, and a path is
 * only ever text for the editor to look up. The runs' text, joined, is the output unchanged. Pure.
 */
import { externalUrl } from "../../../../shared/externalUrl.ts";
import { isCodeExtension } from "../../editor-links/index.ts";
import { type WholePath, wholePaths } from "./wholePaths.ts";

export interface FileRun {
  readonly kind: "file";
  readonly text: string;
  /** Relative to the command's directory, unless absolute or under `~/`. */
  readonly path: string;
  readonly line: number | null;
  readonly column: number | null;
}

export type OutputRun =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "url"; readonly text: string; readonly url: string }
  | FileRun;

type LinkRun = Exclude<OutputRun, { readonly kind: "text" }>;

/** Past either, the rest stays text: a huge log costs nothing and never fills the page with links. */
const MAX_CHARACTERS = 200_000;

export const MAX_LINKS = 500;

/**
 * Anything with a scheme, up to whitespace, a quote, a bracket pair, a backslash or a character
 * that hides or reorders text; other schemes are matched so their tails never read as paths.
 */
const URLS = /(?<![A-Za-z0-9+.-])[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s<>"'`\\\p{Cc}\p{Cf}]+/gu;

const CLOSERS: ReadonlyMap<string, string> = new Map([
  [")", "("],
  ["]", "["],
  ["}", "{"],
]);

const countOf = (text: string, character: string) => text.split(character).length - 1;

/** A URL without the sentence's punctuation or an unmatched closing bracket after it. */
const trimmedUrl = (url: string): string => {
  const extra = new Map(
    [...CLOSERS].map(([close, open]) => [close, countOf(url, close) - countOf(url, open)])
  );

  let end = url.length;

  for (; end > 0; end--) {
    const last = url.charAt(end - 1);
    const unmatched = extra.get(last) ?? 0;

    if (unmatched > 0) extra.set(last, unmatched - 1);
    else if (!/[.,;:!?*|]/.test(last)) break;
  }

  return url.slice(0, end);
};

/**
 * A path, then `:line:column` or `(line,column)`. Each token is tried from its start alone, so
 * the time is linear, and a UNC share (`\\server\…`), which would reach another machine, never
 * matches.
 */
const pathsWith = (separator: string, start: string) =>
  new RegExp(
    String.raw`(?<![\w/\\.:@+~-])((?:${start})?(?:[\w@.+-]+${separator})*[\w@.+-]+\.([A-Za-z]\w{0,9}))` +
      String.raw`(?::(\d{1,9})(?::(\d{1,9}))?|\((\d{1,9})(?:,(\d{1,9}))?\))?(?![\w/\\@+-])`,
    "g"
  );

const POSIX_PATHS = pathsWith("/", "~?/");

const WINDOWS_PATHS = pathsWith(String.raw`[\\/]`, String.raw`~?/|[A-Za-z]:[\\/]`);

/** "example.com/docs/a.md": a host without its scheme, not a folder. */
const HOST_LIKE = /^[\w-]+(?:\.[\w-]+)+[\\/]/;

const DIFF_HEADER = /^(?:diff --git |--- |\+\+\+ )/;

/** Git's `a/` and `b/` in a diff's header lines name its sides, not folders. */
const withoutDiffSide = (path: string, text: string, at: number) => {
  if (!/^[ab]\//.test(path)) return path;
  const line = text.lastIndexOf("\n", at - 1) + 1;

  return DIFF_HEADER.test(text.slice(line, line + 11)) ? path.slice(2) : path;
};

const WHOLE =
  /^(.+\.([A-Za-z]\w{0,9}))(?::(\d{1,9})(?::(\d{1,9}))?|\((\d{1,9})(?:,(\d{1,9}))?\))?$/;

const numberOf = (digits: string | undefined) => (digits === undefined ? null : Number(digits));

interface Found {
  readonly start: number;
  readonly run: LinkRun;
}

const fileAt = (match: RegExpMatchArray, text: string, offset: number): Found | null => {
  const [whole, path = "", extension = "", line, column, row, cell] = match;
  const inFolder = /[\\/]/.test(path);
  const placed = line !== undefined || row !== undefined;

  if (HOST_LIKE.test(path) || !(isCodeExtension(extension) || (inFolder && placed))) return null;

  if (!inFolder && !placed) return null;
  const start = offset + (match.index ?? 0);

  return {
    start,
    run: {
      kind: "file",
      text: whole,
      path: withoutDiffSide(path, text, start),
      line: numberOf(line ?? row),
      column: numberOf(column ?? cell),
    },
  };
};

/** A path the output marks out whole, its place apart; null when it isn't code, config or docs. */
const wholeFile = ({ start, text }: WholePath): Found | null => {
  const [, path = "", extension = "", line, column, row, cell] = WHOLE.exec(text) ?? [];

  return isCodeExtension(extension)
    ? {
        start,
        run: {
          kind: "file",
          text,
          path,
          line: numberOf(line ?? row),
          column: numberOf(column ?? cell),
        },
      }
    : null;
};

/** Every link in order: paths in the text between URLs, and the URLs that may open. */
function* linksIn(text: string, windows: boolean): Generator<Found> {
  const pattern = windows ? WINDOWS_PATHS : POSIX_PATHS;

  function* wordsIn(from: number, to: number): Generator<Found> {
    for (const match of text.slice(from, to).matchAll(pattern)) {
      const found = fileAt(match, text, from);

      if (found !== null) yield found;
    }
  }

  function* filesIn(from: number, to: number): Generator<Found> {
    let after = from;

    for (const whole of wholePaths(text.slice(from, to), windows)) {
      const found = wholeFile({ ...whole, start: from + whole.start });

      if (found === null) continue;
      yield* wordsIn(after, found.start);
      yield found;
      after = found.start + found.run.text.length;
    }

    yield* wordsIn(after, to);
  }

  let at = 0;

  for (const match of text.matchAll(URLS)) {
    yield* filesIn(at, match.index);
    at = match.index + match[0].length;
    const shown = trimmedUrl(match[0]);
    const url = externalUrl(shown);

    if (url !== null) yield { start: match.index, run: { kind: "url", text: shown, url } };
  }

  yield* filesIn(at, text.length);
}

export const outputRuns = (text: string, windows: boolean): ReadonlyArray<OutputRun> => {
  if (text.length > MAX_CHARACTERS) return [{ kind: "text", text }];
  const runs: Array<OutputRun> = [];
  let at = 0;
  let links = 0;

  for (const { start, run } of linksIn(text, windows)) {
    if (start > at) runs.push({ kind: "text", text: text.slice(at, start) });
    runs.push(run);
    at = start + run.text.length;

    if (++links === MAX_LINKS) break;
  }

  if (at < text.length) runs.push({ kind: "text", text: text.slice(at) });

  return runs;
};
