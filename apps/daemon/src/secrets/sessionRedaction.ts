/**
 * Redaction of live Secret Request values in Turn text: each secret raw, JSON-escaped, and in
 * every encoded form the Send Log masker covers (percent, JSON, HTML, base64), then decoded runs.
 */
import { base64Forms, enumeratedForms, secretPatterns } from "../requests/secretForms.ts";
import { maskDecoded } from "../requests/decodedRuns.ts";
import { escapeRegExp, MAX_PASSES, REDACTED, type TextRedaction, textForms } from "./redaction.ts";
import { redactViews } from "./textViews.ts";

/**
 * Shorter secrets would match inside ordinary words and hashes, so they are masked only as whole
 * tokens (not touching a letter or digit; an escape like `\n` or `%0A` before one is a boundary).
 */
export const MIN_SUBSTRING_LENGTH = 6;

/** Decoded base64 and percent runs are searched for a short secret, as a whole token, from this length. */
const MIN_DECODED_LENGTH = 4;

const WORD = "[A-Za-z0-9]";

const BEFORE = `(?:(?<=\\\\[nrtbf])|(?<=%[0-9A-Fa-f]{2})|(?<!${WORD}))`;

/** A secret's UTF-8 bytes in hex, as `xxd -p` and `od -x`-like tools print them. */
const hexForms = (secret: string) => {
  const hex = Buffer.from(secret, "utf8").toString("hex");

  return [hex, hex.toUpperCase()];
};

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
  ...(secret.length >= MIN_SUBSTRING_LENGTH ? hexForms(secret) : []),
];

/** Redaction for `secrets`, or null when there are none. */
export const sessionRedaction = (secrets: ReadonlyArray<string>): TextRedaction | null => {
  const unique = [...new Set(secrets.filter((secret) => secret !== ""))].sort(
    (a, b) => b.length - a.length
  );

  if (unique.length === 0) return null;

  const sources = unique.map(boundedSourceOf);
  // The marker comes first so a secret inside an earlier marker is left alone.
  const pattern = new RegExp([escapeRegExp(REDACTED), ...sources].join("|"), "g");
  const long = unique.filter((secret) => secret.length >= MIN_SUBSTRING_LENGTH);

  const holders = unique
    .filter((secret) => secret.length >= MIN_DECODED_LENGTH)
    .map((secret) => new RegExp(boundedSourceOf(secret)));

  const holdsSecret = (decoded: string) => holders.some((holder) => holder.test(decoded));

  const longHolders = long.map((secret) => new RegExp(sourceOf(secret)));

  const plain = { pattern: new RegExp(sources.join("|"), "g"), holdsSecret };

  const compact = {
    pattern: new RegExp(
      [...long.map(sourceOf), ...long.flatMap(hexForms).map(escapeRegExp)].join("|") || "(?!)",
      "g"
    ),
    holdsSecret: (decoded: string) => longHolders.some((holder) => holder.test(decoded)),
  };

  const once = (text: string) =>
    maskDecoded(text.replace(pattern, REDACTED), holdsSecret, REDACTED);

  const text = (input: string) => {
    let current = input;

    for (let pass = 0; pass < MAX_PASSES; pass++) {
      const next = once(current);

      if (next === current) break;
      current = next;
    }

    return redactViews(current, plain, compact, REDACTED);
  };

  return { text, forms: [...new Set(unique.flatMap(formsOf))] };
};
