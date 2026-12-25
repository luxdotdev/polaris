import { Predicate } from "effect";
import type { byteListTails } from "./byteLists.ts";
import { compactView, isDumpLine, tailViews, withoutControls } from "./textViews.ts";

/**
 * Replacing live secrets with a marker: in text, longest secret first in one pass, and in JSON
 * data by walking its strings, so JSON escapes and schema literals are never rewritten.
 */

/** What stands in for a live secret in anything Polaris records. */
export const REDACTED = "[secret]";

export type Json = null | boolean | number | string | ReadonlyArray<Json> | JsonObject;

export interface JsonObject {
  readonly [key: string]: Json;
}

type Path = ReadonlyArray<string | number>;

/** What replaces a whole string whose schema rejects the marker inside it. */
const FALLBACKS: ReadonlyArray<string> = [REDACTED, "redacted", ""];

export const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Passes until the text stops changing; a secret overlapping the marker could otherwise reappear. */
export const MAX_PASSES = 4;

const jsonEscaped = (text: string) => JSON.stringify(text).slice(1, -1);

const asciiEscaped = (text: string) =>
  text.replace(
    /[\u0080-\uffff]/g,
    (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`
  );

/** Each secret as text may carry it: raw, and JSON-escaped once (also as ASCII) or twice. */
export const textForms = (secrets: ReadonlyArray<string>): ReadonlyArray<string> => [
  ...new Set(
    secrets.flatMap((secret) => {
      const once = jsonEscaped(secret);

      return [secret, once, asciiEscaped(once), jsonEscaped(once)];
    })
  ),
];

/** A text redactor for `secrets`, or null when there are none. */
export const textRedactor = (secrets: ReadonlyArray<string>): ((text: string) => string) | null => {
  if (secrets.length === 0) return null;

  const longestFirst = [...textForms(secrets)].sort((a, b) => b.length - a.length);
  // The marker comes first so a secret inside an earlier marker is left alone.
  const pattern = new RegExp([REDACTED, ...longestFirst].map(escapeRegExp).join("|"), "g");
  const once = (text: string) => text.replace(pattern, REDACTED);

  return (text) => {
    let current = text;

    for (let pass = 0; pass < MAX_PASSES; pass++) {
      const next = once(current);

      if (next === current) return current;
      current = next;
    }

    return current;
  };
};

const isObject = (value: Json): value is JsonObject =>
  Predicate.isObject(value) && !Array.isArray(value);

const isArray = (value: Json): value is ReadonlyArray<Json> => Array.isArray(value);

/** A byte or word written as text, as `hex(b)` gives it. */
const NUMBER_TEXT = /^-?(?:0[xXoO])?[0-9a-fA-F]{1,22}$/;

type IsNumeric = (value: Json) => value is number | string;

const isNumberText = (value: Json): value is string =>
  Predicate.isString(value) && NUMBER_TEXT.test(value);

/**
 * What may spell a secret's bytes in a list: its numbers or its numeric strings. Each is read apart,
 * so an offset written as text between two byte numbers doesn't keep them from being read.
 */
const NUMERIC: ReadonlyArray<IsNumeric> = [Predicate.isNumber, isNumberText];

/** Bytes given partly as numbers and partly as text. */
const isEither: IsNumeric = (value) => Predicate.isNumber(value) || isNumberText(value);

const numericIn = (value: Json, isNumeric: IsNumeric): ReadonlyArray<string> => {
  if (isNumeric(value)) return [String(value)];

  if (isArray(value)) return value.flatMap((child) => numericIn(child, isNumeric));

  return isObject(value)
    ? Object.values(value).flatMap((child) => numericIn(child, isNumeric))
    : [];
};

/**
 * The kinds of number in `value` whose texts, one a line, still hold a secret. Both together only
 * where neither does alone: beside byte numbers, a string that looks like hex is an id or a word.
 */
const spelling = (value: Json, text: (s: string) => string): ReadonlyArray<IsNumeric> => {
  // Numbers and their strings often read alike: worked out once, but true of each kind.
  const known = new Map<string, boolean>();

  const spells = (isNumeric: IsNumeric) => {
    const shown = numericIn(value, isNumeric).join("\n");
    const found = known.get(shown) ?? (shown !== "" && text(shown) !== shown);
    known.set(shown, found);

    return found;
  };

  const alone = NUMERIC.filter(spells);

  return alone.length > 0 || !spells(isEither) ? alone : [isEither];
};

/** Which numbers directly in a list or object spell a secret together, as its bytes. */
const spelledIn = (children: ReadonlyArray<Json>, text: (s: string) => string) => {
  // One that holds a secret by itself is redacted alone, not with the numbers beside it.
  const direct = children.filter(
    (child) =>
      (Predicate.isNumber(child) || Predicate.isString(child)) &&
      text(String(child)) === String(child)
  );

  const kinds = spelling(direct, text);

  return (child: Json) => kinds.some((isNumeric) => isNumeric(child));
};

const redactNode = (value: Json, text: (s: string) => string, numbers: boolean): Json => {
  if (Predicate.isString(value)) return text(value);

  if (Predicate.isNumber(value)) {
    const shown = String(value);
    const safe = numbers ? text(shown) : shown;

    return safe === shown ? value : safe;
  }

  if (!isArray(value) && !isObject(value)) return value;

  const isByte = numbers ? spelledIn(Object.values(value), text) : () => false;

  const redacted = (child: Json) => (isByte(child) ? REDACTED : redactNode(child, text, numbers));

  return isArray(value)
    ? value.map(redacted)
    : Object.fromEntries(Object.entries(value).map(([key, child]) => [text(key), redacted(child)]));
};

const hideNumbers = (value: Json, kinds: ReadonlyArray<IsNumeric>): Json => {
  if (kinds.some((isNumeric) => isNumeric(value))) return REDACTED;

  if (isArray(value)) return value.map((child) => hideNumbers(child, kinds));

  return isObject(value)
    ? Object.fromEntries(
        Object.entries(value).map(([key, child]) => [key, hideNumbers(child, kinds)])
      )
    : value;
};

/**
 * `value` with `text` applied to every string and object key, deeply. A number whose digits hold a
 * secret becomes the redacted text, and so do numbers, also as strings, that are its bytes together;
 * all are first checked at once, so long lists cost one pass.
 */
export const redactDeep = (value: Json, text: (s: string) => string): Json => {
  if (spelling(value, text).length === 0) return redactNode(value, text, false);
  const redacted = redactNode(value, text, true);

  // Bytes spread over several lists (`[[115, 107], [95]]`): no one list accounts for them.
  const left = spelling(redacted, text);

  return left.length > 0 ? hideNumbers(redacted, left) : redacted;
};

/** `value` with `change` applied to every string in it, but not to object keys. */
export const mapStrings = (value: Json, change: (text: string) => string): Json => {
  if (Predicate.isString(value)) return change(value);

  if (isArray(value)) return value.map((child) => mapStrings(child, change));

  return isObject(value)
    ? Object.fromEntries(
        Object.entries(value).map(([key, child]) => [key, mapStrings(child, change)])
      )
    : value;
};

/** `root` with the node at `path` replaced by `change(node)`. */
const updateAt = (root: Json, path: Path, change: (node: Json) => Json): Json => {
  if (path.length === 0) return change(root);

  const [head, ...rest] = path;

  if (isArray(root))
    return root.map((child, index) => (index === head ? updateAt(child, rest, change) : child));

  if (!isObject(root) || !Predicate.isString(head) || !(head in root)) return root;

  return { ...root, [head]: updateAt(root[head]!, rest, change) };
};

const renameKey = (node: Json, from: string, to: string): Json =>
  isObject(node)
    ? Object.fromEntries(Object.entries(node).map(([k, v]) => [k === from ? to : k, v]))
    : node;

/**
 * `value` with every secret redacted that `valid` still accepts. Where redacting a whole node
 * breaks `valid` (a schema literal or tag holds the secret), its children are tried one by one.
 */
export const redactValid = (
  value: Json,
  text: (s: string) => string,
  valid: (candidate: Json) => boolean
): Json => {
  let current = value;

  const accept = (candidate: Json) => {
    if (!valid(candidate)) return false;

    current = candidate;

    return true;
  };

  const visitKeys = (node: JsonObject, path: Path) => {
    for (const key of Object.keys(node)) {
      const renamed = text(key);

      if (renamed !== key) accept(updateAt(current, path, (at) => renameKey(at, key, renamed)));
    }
  };

  const visit = (node: Json, path: Path): void => {
    const redacted = redactDeep(node, text);

    if (JSON.stringify(redacted) === JSON.stringify(node)) return;

    if (accept(updateAt(current, path, () => redacted))) return;

    // Fail closed: a string that rejects the marker is replaced whole, unless only its own value fits.
    if (Predicate.isString(node)) {
      FALLBACKS.some((fallback) => accept(updateAt(current, path, () => fallback)));

      return;
    }

    if (isArray(node)) node.forEach((child, index) => visit(child, [...path, index]));
    else if (isObject(node)) {
      for (const [key, child] of Object.entries(node)) visit(child, [...path, key]);

      visitKeys(node, path);
    }
  };

  visit(value, []);

  return current;
};

/** Length of the longest suffix of `text` that could still grow into one of `forms`. */
export const pendingTail = (text: string, forms: ReadonlyArray<string>) => {
  const longest = forms.reduce((most, form) => Math.max(most, form.length - 1), 0);
  const first = new Set(forms.map((form) => form[0]));

  for (let start = Math.max(0, text.length - longest); start < text.length; start++) {
    if (!first.has(text[start])) continue;
    const suffix = text.slice(start);

    if (forms.some((form) => form.length > suffix.length && form.startsWith(suffix)))
      return text.length - start;
  }

  return 0;
};

/** Redacts text that arrives in chunks per stream key, so a secret split across chunks is caught. */
export interface StreamRedactor {
  /** The part of `text` safe to send now; a tail that may begin a secret is held for the next chunk. */
  readonly push: (key: ReadonlyArray<string>, text: string) => string;
  /** Drops what is held for every key that starts with `prefix` (its stream ended). */
  readonly end: (prefix: ReadonlyArray<string>) => void;
}

const keyOf = (parts: ReadonlyArray<string>) => parts.map((part) => `${part}\u0000`).join("");

/** A text redactor with the literal forms a secret may take, for holding a streamed tail. */
export interface TextRedaction {
  readonly text: (text: string) => string;
  readonly forms: ReadonlyArray<string>;
  /** The secrets' {@link textForms} alone, for looking in text whose other escapes were decoded. */
  readonly literals: ReadonlyArray<string>;
  readonly readByteTails: typeof byteListTails;
}

/** Of a longer run only the end is held, so one endless run can't stall a stream. */
const MAX_HELD_RUN = 16 * 1024;

const heldRuns = new WeakMap<ReadonlyArray<string>, number>();

/** How much of a run's end to hold: any layered form of a secret; twice the longest covers base64 over it. */
const heldRunOf = (forms: ReadonlyArray<string>) => {
  const known =
    heldRuns.get(forms) ??
    forms.reduce((most, form) => Math.max(most, 2 * form.length), MAX_HELD_RUN);

  heldRuns.set(forms, known);

  return known;
};

/** Characters of an encoded run (base64, percent, JSON or HTML escapes) a secret may be inside. */
const ENCODED = /[A-Za-z0-9+/=_%\\&#;.-]/;

/** Length of the encoded run ending `text`, at most `most`, scanned backwards so that bounds the cost. */
const encodedRun = (text: string, most: number) => {
  let start = text.length;

  while (start > 0 && text.length - start < most && ENCODED.test(text[start - 1]!)) start--;

  return text.length - start;
};

const ESC = "\u001b";

/** Length of an escape sequence still open at the end: a lone ESC, or CSI or OSC unfinished. */
const openEscape = (text: string) => {
  const at = text.lastIndexOf(ESC);

  if (at < 0 || text.length - at > MAX_HELD_RUN) return 0;
  const rest = text.slice(at + 1);

  const open =
    rest === "" ||
    /^\[[0-?]*[ -/]*$/.test(rest) ||
    (rest.startsWith("]") && !rest.includes("\u0007"));

  return open ? text.length - at : 0;
};

/** A complete line of wrapped base64 (`base64`, `openssl base64` wrap at 64 or 76). */
const BASE64_LINE = /^[A-Za-z0-9+/_-]{16,}={0,2}$/;

/** A partial last line that may still become a dump or base64 line. */
const OPEN_LINE = /^[\s>|+#*-]{0,8}[A-Za-z0-9+/=_-]*$/;

/** Length of the trailing block of dump or wrapped base64 lines, which a view reads as one. */
const lineBlock = (text: string, most: number) => {
  let start = text.length;
  let lineEnd = text.length;
  let open = !text.endsWith("\n");

  if (!open) lineEnd--;

  while (lineEnd > 0) {
    const lineStart = text.lastIndexOf("\n", lineEnd - 1) + 1;

    if (text.length - lineStart > most) break;
    const line = withoutControls(text.slice(lineStart, lineEnd));

    // An open line can hold only a colour code so far; an empty complete line ends the block.
    const joins = isDumpLine(line) || (open ? OPEN_LINE.test(line) : BASE64_LINE.test(line));

    if (!joins) break;
    start = lineStart;
    open = false;
    lineEnd = lineStart - 1;
  }

  return text.length - start;
};

/** Where the last `wanted` non-whitespace characters start, at most `most` characters back in all. */
const compactWindow = (text: string, wanted: number, most: number) => {
  let from = text.length;
  let counted = 0;

  while (from > 0 && counted < wanted && text.length - from < most)
    if (!/\s/.test(text[--from]!)) counted++;

  return from;
};

const withoutSpaces = (forms: ReadonlyArray<string>) =>
  forms.map((form) => form.replace(/\s+/g, ""));

const compactForms = new WeakMap<ReadonlyArray<string>, ReadonlyArray<string>>();

/** `forms` without whitespace, worked out once per redaction rather than for every delta. */
const compactOf = (forms: ReadonlyArray<string>) => {
  const known = compactForms.get(forms) ?? withoutSpaces(forms);
  compactForms.set(forms, known);

  return known;
};

/** Where to read from so the end of `text` can hold a secret in any escaped or spread-out form. */
const windowStart = (text: string, forms: ReadonlyArray<string>, most: number) =>
  compactWindow(
    text,
    16 * forms.reduce((longest, form) => Math.max(longest, form.length), 0) + 256,
    most
  );

/** Length of a suffix that may begin a secret once whitespace and control sequences are gone. */
const compactTail = (text: string, forms: ReadonlyArray<string>, most: number) => {
  const from = windowStart(text, forms, most);
  const view = compactView(text.slice(from));
  const tail = pendingTail(view.text, compactOf(forms));

  return tail === 0 ? 0 : text.length - from - view.at[view.text.length - tail]!;
};

/** Length of a suffix that may begin a secret once its escapes, also one cut short, are decoded. */
const escapedTail = (
  text: string,
  literals: ReadonlyArray<string>,
  readByteTails: typeof byteListTails,
  most: number
) => {
  const from = windowStart(text, literals, most);
  const wanted = compactOf(literals);

  return tailViews(text.slice(from), readByteTails).reduce((longest, view) => {
    const tail = pendingTail(view.text, wanted);

    return tail === 0
      ? longest
      : Math.max(longest, text.length - from - view.at[view.text.length - tail]!);
  }, 0);
};

/**
 * Length of the end of `text` to hold while a secret is live: a suffix that may begin one of
 * its forms (also escaped, or with line breaks and colour codes inside it), an encoded run, an open
 * escape sequence with what is held before it, or a block of dump or base64 lines.
 */
export const heldTail = (
  text: string,
  { forms, literals, readByteTails }: Omit<TextRedaction, "text">
) => {
  const open = openEscape(text);
  const settled = text.slice(0, text.length - open);
  const most = heldRunOf(forms);

  const tail =
    open +
    Math.max(
      pendingTail(settled, forms),
      encodedRun(settled, most),
      compactTail(settled, forms, most),
      escapedTail(settled, literals, readByteTails, most),
      lineBlock(settled, most)
    );

  // Never cuts an escape sequence in two: the half held back would no longer read as one.
  return tail + openEscape(text.slice(0, text.length - tail));
};

/** Fewer characters than this at the end of a word say nothing: `text` ends in the `t` of `tskey-`. */
const MIN_STARTED = 3;

/** Length of the end of `text` that visibly starts a secret, for a string that is likely whole. */
export const startedTail = (
  text: string,
  { forms, literals, readByteTails }: Omit<TextRedaction, "text">
) => {
  const most = heldRunOf(forms);

  const tail = Math.max(
    pendingTail(text, forms),
    compactTail(text, forms, most),
    escapedTail(text, literals, readByteTails, most)
  );

  return tail < MIN_STARTED ? 0 : tail;
};

/** Length of a dump block whose last line is unfinished: its columns still repeat the same bytes. */
const openDump = (text: string, { forms }: TextRedaction) =>
  isDumpLine(withoutControls(text.slice(text.lastIndexOf("\n") + 1)))
    ? lineBlock(text, heldRunOf(forms))
    : 0;

/** The redaction a held tail was checked against, then `next`'s, so a change can't release it. */
const both = (held: TextRedaction | null, next: TextRedaction | null): TextRedaction | null =>
  held === null || held === next
    ? next
    : next === null
      ? held
      : {
          text: (text) => next.text(held.text(text)),
          forms: [...new Set([...held.forms, ...next.forms])],
          literals: [...new Set([...held.literals, ...next.literals])],
          readByteTails: next.readByteTails,
        };

export const streamRedactor = (current: () => TextRedaction | null): StreamRedactor => {
  const held = new Map<string, { text: string; redaction: TextRedaction }>();

  return {
    push: (parts, text) => {
      const key = keyOf(parts);
      const before = held.get(key);
      const redaction = both(before?.redaction ?? null, current());
      const combined = (before?.text ?? "") + text;
      held.delete(key);

      if (redaction === null) return combined;
      const dump = combined.length - openDump(combined, redaction);
      const redacted = redaction.text(combined.slice(0, dump));
      const tail = heldTail(redacted, redaction);
      const rest = redacted.slice(redacted.length - tail) + combined.slice(dump);

      if (rest !== "") held.set(key, { text: rest, redaction });

      return redacted.slice(0, redacted.length - tail);
    },
    end: (parts) => {
      const prefix = keyOf(parts);

      for (const key of held.keys()) if (key.startsWith(prefix)) held.delete(key);
    },
  };
};
