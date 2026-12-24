/**
 * Secrets a command prints split or re-encoded: cut by colour codes or line wrapping (`fold`,
 * base64 at 76 columns), in a hex dump (`xxd`, `hexdump -C`, `od -c`), or quoted and escaped
 * (shell, repr, JSON `\uXXXX`, HTML). Each is found in a view of the text and its span replaced.
 */
import { decodedRanges } from "../requests/decodedRuns.ts";

export interface Range {
  readonly start: number;
  readonly end: number;
}

/** What the views look for: a global pattern of the secrets' forms, and a test on decoded text. */
export interface ViewMatchers {
  readonly pattern: RegExp;
  readonly holdsSecret: (decoded: string) => boolean;
}

/** Text with characters removed or decoded, and the original span each kept one came from. */
interface View {
  readonly text: string;
  readonly at: ReadonlyArray<number>;
  readonly until: ReadonlyArray<number>;
}

// CSI, OSC and two-character escapes, then any other control character but tab and newline.
const CONTROL = String.raw`(?![\t\n])\p{Cc}`;

const VT = new RegExp(
  String.raw`${CONTROL}\[[0-?]*[ -/]*[@-~]|${CONTROL}\][^\p{Cc}]*(?:${CONTROL}\\?)?|${CONTROL}[@-_]|${CONTROL}`,
  "gu"
);

/** Builds a view one decoded piece at a time; each piece maps to its source span. */
const viewBuilder = (source: View) => {
  const kept: string[] = [];
  const at: number[] = [];
  const until: number[] = [];

  return {
    emit: (decoded: string, from: number, to: number) => {
      for (let unit = 0; unit < decoded.length; unit++) {
        kept.push(decoded[unit]!);
        at.push(source.at[from]!);
        until.push(source.until[to - 1]!);
      }
    },
    copy: (from: number, to: number) => {
      for (let i = from; i < to; i++) {
        kept.push(source.text[i]!);
        at.push(source.at[i]!);
        until.push(source.until[i]!);
      }
    },
    view: (): View => ({ text: kept.join(""), at, until }),
  };
};

const identity = (text: string): View => {
  const at = Array.from({ length: text.length }, (_, i) => i);

  return { text, at, until: at.map((i) => i + 1) };
};

/** `text` without the matches of `drop`, each kept character mapped to its place in `text`. */
const viewOf = (text: string, drop: RegExp): View => {
  const source = identity(text);
  const out = viewBuilder(source);
  let copied = 0;

  for (const match of text.matchAll(drop)) {
    out.copy(copied, match.index);
    copied = match.index + match[0].length;
  }

  out.copy(copied, text.length);

  return out.view();
};

const SPLICES = ["'\\''", `'"'"'`, "''"];

const ENTITY = /&#(\d{1,7});|&#[xX]([0-9a-fA-F]{1,6});|&(amp|lt|gt|quot|apos);/y;

const NAMED = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
]);

/** What a backslash before each letter means in JSON, C and bash `$'…'` strings. */
const CHARACTER_ESCAPES = new Map([
  ["n", "\n"],
  ["t", "\t"],
  ["r", "\r"],
  ["b", "\b"],
  ["f", "\f"],
  ["v", "\v"],
  ["a", "\u0007"],
  ["e", "\u001b"],
]);

const HEX4 = /^[0-9a-fA-F]{4}$/;

const HEX2 = /^[0-9a-fA-F]{2}$/;

const codePoint = (digits: string, radix: number) => {
  const point = Number.parseInt(digits, radix);

  return point <= 0x10ffff ? String.fromCodePoint(point) : "";
};

const entityText = ([whole, decimal, hex, named]: RegExpExecArray) => {
  if (decimal !== undefined) return codePoint(decimal, 10);

  if (hex !== undefined) return codePoint(hex, 16);

  return NAMED.get(named ?? "") ?? whole;
};

/** How a run of backslashes starting at `start` decodes, and where it ends. */
const backslashRun = (text: string, start: number) => {
  let end = start;

  while (text[end] === "\\") end++;

  if (text[end] === "u" && HEX4.test(text.slice(end + 1, end + 5)))
    return {
      pairs: 0,
      decoded: String.fromCharCode(Number.parseInt(text.slice(end + 1, end + 5), 16)),
      next: end + 5,
    };

  const count = end - start;

  if (count % 2 === 0 || end >= text.length)
    return { pairs: count >> 1, decoded: count % 2 === 0 ? "" : "\\", next: end };

  const escaped = text[end]!;

  if (escaped === "x" && HEX2.test(text.slice(end + 1, end + 3)))
    return {
      pairs: count >> 1,
      decoded: String.fromCharCode(Number.parseInt(text.slice(end + 1, end + 3), 16)),
      next: end + 3,
    };

  return { pairs: count >> 1, decoded: CHARACTER_ESCAPES.get(escaped) ?? escaped, next: end + 1 };
};

/**
 * One left-to-right pass, linear in the text: with `splices` shell quote splices (`'\''`, `'"'"'`,
 * `''`) become `'`, and with `escapes` backslash escapes (`printf %q`, repr, JSON `\uXXXX`) and
 * HTML entities are decoded.
 */
const decodeView = (
  source: View,
  { splices, escapes }: { readonly splices: boolean; readonly escapes: boolean }
): View => {
  const { text } = source;
  const out = viewBuilder(source);

  /** Decodes what starts at `i` into `out`; returns where the next piece starts. */
  const step = (i: number) => {
    const splice =
      splices && text[i] === "'" ? SPLICES.find((form) => text.startsWith(form, i)) : undefined;

    if (splice !== undefined) {
      out.emit("'", i, i + splice.length);

      return i + splice.length;
    }

    if (escapes && text[i] === "\\") {
      const run = backslashRun(text, i);

      for (let pair = 0; pair < run.pairs; pair++) out.emit("\\", i + 2 * pair, i + 2 * pair + 2);

      if (run.decoded !== "") out.emit(run.decoded, i + 2 * run.pairs, run.next);

      return run.next;
    }

    ENTITY.lastIndex = i;
    const entity = escapes && text[i] === "&" ? ENTITY.exec(text) : null;

    if (entity === null) {
      out.copy(i, i + 1);

      return i + 1;
    }

    out.emit(entityText(entity), i, i + entity[0].length);

    return i + entity[0].length;
  };

  for (let i = 0; i < text.length;) i = step(i);

  return out.view();
};

const SPLICED = { splices: true, escapes: false };

const ESCAPED = { splices: false, escapes: true };

const BOTH = { splices: true, escapes: true };

/** Shell-quoted text inside a JSON string, one or two deep: every escape first, then the splices. */
const splicedInsideEscapes = (source: View): ReadonlyArray<View> => {
  // Without both a quote and an escape these equal the views below, so nothing is decoded twice.
  if (!source.text.includes("'") || !/[\\&]/.test(source.text)) return [];
  const once = decodeView(source, ESCAPED);

  return [decodeView(once, SPLICED), decodeView(decodeView(once, ESCAPED), SPLICED)];
};

/**
 * The views quoting and escaping need: quote splices only (single-quoted shell keeps its
 * backslashes), escapes decoded once, and twice (a value escaped for JSON inside JSON), and splices
 * found only after unescaping (`jq -Rs @sh`).
 */
const unescapedViews = (source: View): ReadonlyArray<View> => {
  const quotes = decodeView(source, SPLICED);
  const once = decodeView(source, BOTH);
  const twice = decodeView(once, BOTH);

  return [quotes, once, twice, ...splicedInsideEscapes(source)].filter(
    (view, index, all) =>
      view.text !== source.text && all.findIndex((other) => other.text === view.text) === index
  );
};

const matchRanges = (view: View, { pattern, holdsSecret }: ViewMatchers): Array<Range> => {
  const found: Array<Range> = [...view.text.matchAll(new RegExp(pattern.source, "g"))].flatMap(
    (match) => (match[0] === "" ? [] : [{ start: match.index, end: match.index + match[0].length }])
  );

  return [...found, ...decodedRanges(view.text, holdsSecret)].map(({ start, end }) => ({
    start: view.at[start]!,
    end: view.until[end - 1]!,
  }));
};

const OFFSET = /^([0-9a-fA-F]{6,16}):?(?=\s|$)/;

const HEX_TOKEN = /^(?:[0-9a-fA-F]{2}){1,2}$/;

const OD_ESCAPES = new Map(
  Object.entries({
    "\\0": "\0",
    "\\a": "\u0007",
    "\\b": "\b",
    "\\f": "\f",
    "\\n": "\n",
    "\\r": "\r",
    "\\t": "\t",
    "\\v": "\v",
  })
);

/** The ASCII column of an `xxd` or `hexdump -C` line. */
const asciiColumn = (rest: string) => {
  const trimmed = rest.trimEnd();
  const first = trimmed.indexOf("|");

  // Between the first and the last bar, found by index: a regex here backtracks on a run of bars.
  if (trimmed.endsWith("|") && first < trimmed.length - 1) return trimmed.slice(first + 1, -1);

  return /^.*\s{2}(\S.*)$/.exec(rest)?.[1] ?? "";
};

/** The hex columns as bytes, in order and with each 4-digit group byte-swapped (`hexdump`, `od -x`). */
const hexColumns = (rest: string): [Buffer, Buffer] => {
  const tokens: string[] = [];

  for (const token of rest.trim().split(/\s+/)) {
    if (!HEX_TOKEN.test(token)) break;
    tokens.push(token);
  }

  const swapped = tokens.map((token) =>
    token.length === 4 ? token.slice(2) + token.slice(0, 2) : token
  );

  return [Buffer.from(tokens.join(""), "hex"), Buffer.from(swapped.join(""), "hex")];
};

/** An `od -c` line's characters: fields four columns wide (BSD adds a leading space), octal for other bytes. */
const odCharacters = (rest: string) => {
  const fields = rest.match(/.{1,4}/g) ?? [];

  if (fields.some((field) => field.trim().length > 3)) return "";

  return fields
    .map((field) => {
      const value = field.trim();

      if (value === "") return " ";

      if (value === "**") return "";

      if (/^[0-7]{3}$/.test(value)) return String.fromCharCode(Number.parseInt(value, 8));

      return OD_ESCAPES.get(value) ?? value;
    })
    .join("");
};

/** `text` without control sequences and whitespace, and where each kept character came from. */
export const compactView = (
  text: string
): { readonly text: string; readonly at: ReadonlyArray<number> } =>
  viewOf(text, new RegExp(`${VT.source}|\\s+`, "gu"));

/** Whether a line starts with a dump offset (`xxd`, `hexdump`, `od`). */
export const isDumpLine = (line: string) => OFFSET.test(line);

/** Every run of dump lines (each starting with an offset) whose bytes or characters hold a secret. */
const dumpRanges = (text: string, holds: (decoded: string) => boolean): Array<Range> => {
  const ranges: Array<Range> = [];
  let block: Array<{ start: number; end: number; rest: string }> = [];

  const close = () => {
    if (block.length === 0) return;

    const rests = block.map((line) => line.rest);
    const columns = rests.map(hexColumns);
    const ordered = columns.map(([bytes]) => bytes);
    const swapped = columns.map(([, bytes]) => bytes);

    const candidates = [
      rests.map(asciiColumn).join(""),
      rests.map(odCharacters).join(""),
      rests.map((rest) => odCharacters(rest.slice(1))).join(""),
      Buffer.concat(ordered).toString("latin1"),
      Buffer.concat(ordered).toString("utf8"),
      Buffer.concat(swapped).toString("utf8"),
    ];

    if (candidates.some(holds)) ranges.push({ start: block[0]!.start, end: block.at(-1)!.end });
    block = [];
  };

  let start = 0;

  for (const line of text.split("\n")) {
    const offset = OFFSET.exec(line);

    if (offset === null) close();
    else block.push({ start, end: start + line.length, rest: line.slice(offset[0].length) });
    start += line.length + 1;
  }

  close();

  return ranges;
};

/** Whether `range` lies inside one of `markers` (sorted, disjoint), by binary search. */
const insideMarker = (markers: ReadonlyArray<Range>, range: Range) => {
  let low = 0;
  let high = markers.length - 1;

  while (low <= high) {
    const middle = (low + high) >> 1;
    const marker = markers[middle]!;

    if (marker.start > range.start) high = middle - 1;
    else if (marker.end < range.end) low = middle + 1;
    else return true;
  }

  return false;
};

/** `text` with every span in `ranges` replaced by `marker`; overlapping spans merge. */
const splice = (text: string, ranges: ReadonlyArray<Range>, marker: string) => {
  const sorted = [...ranges].sort((a, b) => a.start - b.start);
  const parts: string[] = [];
  let copied = 0;

  for (const { start, end } of sorted) {
    if (end <= copied) continue;
    parts.push(text.slice(copied, Math.max(copied, start)), marker);
    copied = end;
  }

  return parts.join("") + text.slice(copied);
};

/**
 * `text` with secrets found in its views replaced by `marker`: `plain` in the text without
 * control sequences, `compact` there with whitespace removed too, and `plain` in hex dumps.
 */
export const redactViews = (
  text: string,
  plain: ViewMatchers,
  compact: ViewMatchers,
  marker: string
): string => {
  const markers = [
    ...text.matchAll(new RegExp(marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g")),
  ].map((match) => ({ start: match.index, end: match.index + marker.length }));

  const controls = viewOf(text, VT);
  const clean = controls.text === text;

  const ranges = [
    ...(clean ? [] : matchRanges(controls, plain)),
    ...unescapedViews(controls).flatMap((view) => matchRanges(view, plain)),
    ...matchRanges(viewOf(text, new RegExp(`${VT.source}|\\s+`, "gu")), compact),
    ...dumpRanges(controls.text, plain.holdsSecret).map(({ start, end }) =>
      clean ? { start, end } : { start: controls.at[start]!, end: controls.at[end - 1]! + 1 }
    ),
  ].filter((range) => !insideMarker(markers, range));

  return ranges.length === 0 ? text : splice(text, ranges, marker);
};
