/**
 * Redaction of live Secret Request values in Turn text: each secret raw, JSON-escaped, and in
 * every encoded form the Send Log masker covers (percent, JSON, HTML, base64), then decoded runs.
 */
import {
  base64Forms,
  encodedForms,
  enumeratedForms,
  MIN_SUBSTRING_LENGTH,
  patternsOf,
  secretPatterns,
} from "../requests/secretForms.ts";
import { withParts } from "../requests/secretParts.ts";
import { maskDecoded } from "../requests/decodedRuns.ts";
import { byteListRanges, byteListTails, byteText } from "./byteLists.ts";
import { escapeRegExp, MAX_PASSES, REDACTED, type TextRedaction, textForms } from "./redaction.ts";
import { redactViews } from "./textViews.ts";

/** Decoded base64 and percent runs are searched for a short secret, as a whole token, from this length. */
const MIN_DECODED_LENGTH = 4;

const WORD = "[A-Za-z0-9]";

/** A short secret starts after no letter or digit; an escape like `\n` or `%0A` is a boundary too. */
const BEFORE = `(?:(?<=\\\\[nrtbf])|(?<=%[0-9A-Fa-f]{2})|(?<!${WORD}))`;

/** One secret's pattern: the Send Log's encodings plus the JSON-escaped forms Turn text carries. */
const sourceOf = (secret: string) =>
  [
    ...secretPatterns([secret]).map((pattern) => pattern.source),
    ...textForms([secret]).map(escapeRegExp),
  ].join("|");

const boundedSourceOf = (secret: string) =>
  secret.length >= MIN_SUBSTRING_LENGTH
    ? sourceOf(secret)
    : `${BEFORE}(?:${sourceOf(secret)})(?!${WORD})`;

/** A secret as shells and reprs quote it: `printf %q`, `declare -p`, and quote splices. */
const quotedForms = (secret: string) => [
  secret.replace(/[^\w@%+=:,./-]/g, "\\$&"),
  secret.replace(/[$"\\`]/g, "\\$&"),
  ...["'\\''", `'"'"'`, "''", "\\'"].map((quote) => secret.replaceAll("'", quote)),
];

/** The literal forms a streamed tail may be the start of. */
const formsOf = (secret: string) => [
  ...textForms([secret]),
  ...quotedForms(secret),
  ...base64Forms(secret),
  ...enumeratedForms(secret),
  ...encodedForms(secret),
];

/** Redaction for `secrets`, or null when there are none. */
export const sessionRedaction = (secrets: ReadonlyArray<string>): TextRedaction | null => {
  const unique = withParts(secrets.filter((secret) => secret !== "")).toSorted(
    (a, b) => b.length - a.length
  );

  if (unique.length === 0) return null;

  const sources = unique.map(boundedSourceOf);

  // The marker comes first so a secret inside an earlier marker is left alone.
  const patterns = patternsOf(sources).map(
    ({ source }) => new RegExp(`${escapeRegExp(REDACTED)}|${source}`, "g")
  );

  const long = unique.filter((secret) => secret.length >= MIN_SUBSTRING_LENGTH);

  const holders = unique
    .filter((secret) => secret.length >= MIN_DECODED_LENGTH)
    .map((secret) => new RegExp(boundedSourceOf(secret)));

  const holdsSecret = (decoded: string) => holders.some((holder) => holder.test(decoded));

  const longHolders = long.map((secret) => new RegExp(sourceOf(secret)));

  const plain = { patterns: patternsOf(sources), holdsSecret };

  const compact = {
    patterns: patternsOf(long.map(sourceOf)),
    literals: long.flatMap(encodedForms),
    bytes: long.map(byteText),
    holdsSecret: (decoded: string) => longHolders.some((holder) => holder.test(decoded)),
  };

  const once = (text: string) =>
    maskDecoded(
      patterns.reduce((out, pattern) => out.replace(pattern, REDACTED), text),
      holdsSecret,
      REDACTED
    );

  const text = (input: string) => {
    let current = input;

    for (let pass = 0; pass < MAX_PASSES; pass++) {
      const next = once(current);

      if (next === current) break;
      current = next;
    }

    return redactViews(current, plain, compact, REDACTED, byteListRanges);
  };

  return {
    text,
    forms: [...new Set(unique.flatMap(formsOf))],
    literals: [...textForms(unique), ...unique.map(byteText)],
    readByteTails: byteListTails,
  };
};
