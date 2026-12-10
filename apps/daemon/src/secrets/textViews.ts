/**
 * Secrets a command prints split or re-encoded: cut by colour codes or line wrapping (`fold`,
 * base64 at 76 columns), in a hex dump (`xxd`, `hexdump -C`, `od -c`), or quoted and escaped
 * (shell, repr, JSON `\uXXXX`, HTML). Each is found in a view of the text and its span replaced.
 */
import { decodedRanges } from "../requests/scrub.ts";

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

/** `source` with each match of `pattern` replaced by `decode(match)`, spans mapped through. */
const rewrite = (
  source: View,
  pattern: RegExp,
  decode: (match: RegExpExecArray) => string
): View => {
  const { text } = source;
  const kept: string[] = [];
  const at: number[] = [];
  const until: number[] = [];
  let copied = 0;

  const keep = (end: number) => {
    for (let i = copied; i < end; i++) {
      kept.push(text[i]!);
      at.push(source.at[i]!);
      until.push(source.until[i]!);
    }
  };

  for (const match of text.matchAll(pattern)) {
    keep(match.index);
    const end = match.index + match[0].length;

    for (const char of decode(match)) {
      kept.push(char);
      at.push(source.at[match.index]!);
      until.push(source.until[end - 1]!);
    }

    copied = end;
  }

  keep(text.length);

  return { text: kept.join(""), at, until };
};

const identity = (text: string): View => {
  const at = Array.from({ length: text.length }, (_, i) => i);

  return { text, at, until: at.map((i) => i + 1) };
};

const viewOf = (text: string, drop: RegExp): View => rewrite(identity(text), drop, () => "");

/**
 * Shell and language quoting (`printf %q`, `declare -p`, `set -x`, repr, `shlex.quote`), JSON
 * `\uXXXX` (escaped any number of times) and HTML entities, each decoded to its character.
 */
const ESCAPES =
  /'\\''|'"'"'|''|\\+u([0-9a-fA-F]{4})|&#(\d{1,7});|&#[xX]([0-9a-fA-F]{1,6});|&(amp|lt|gt|quot|apos);|\\([\s\S])/g;

const NAMED = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
]);

const codePoint = (digits: string, radix: number) => {
  const point = Number.parseInt(digits, radix);

  return point <= 0x10ffff ? String.fromCodePoint(point) : "";
};

const unescapeOne = ([whole, unit, decimal, hex, named, escaped]: RegExpExecArray) => {
  if (unit !== undefined) return String.fromCharCode(Number.parseInt(unit, 16));

  if (decimal !== undefined) return codePoint(decimal, 10);

  if (hex !== undefined) return codePoint(hex, 16);

  if (named !== undefined) return NAMED.get(named) ?? whole;

  return escaped ?? "'";
};

/** The text with escapes decoded twice, so a value escaped for JSON inside JSON is read too. */
const unescaped = (text: string): View =>
  rewrite(rewrite(identity(text), ESCAPES, unescapeOne), ESCAPES, unescapeOne);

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
const asciiColumn = (rest: string) =>
  /\|(.*)\|\s*$/.exec(rest)?.[1] ?? /^.*\s{2}(\S.*)$/.exec(rest)?.[1] ?? "";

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
  const decoded = unescaped(controls.text === text ? text : controls.text);

  const ranges = [
    ...(controls.text === text ? [] : matchRanges(controls, plain)),
    ...(decoded.text === controls.text
      ? []
      : matchRanges(decoded, plain).map(({ start, end }) =>
          controls.text === text
            ? { start, end }
            : { start: controls.at[start]!, end: controls.until[end - 1]! }
        )),
    ...matchRanges(viewOf(text, new RegExp(`${VT.source}|\\s+`, "gu")), compact),
    ...dumpRanges(controls.text === text ? text : controls.text, plain.holdsSecret).map(
      ({ start, end }) =>
        controls.text === text
          ? { start, end }
          : { start: controls.at[start]!, end: controls.at[end - 1]! + 1 }
    ),
  ].filter((range) => !markers.some((at) => range.start >= at.start && range.end <= at.end));

  return ranges.length === 0 ? text : splice(text, ranges, marker);
};
