/**
 * Redaction of live Secret Request values in Turn text: each secret raw, JSON-escaped, and in
 * every encoded form the Send Log masker covers (percent, JSON, HTML, base64), then decoded runs.
 */
import { base64Forms, enumeratedForms, secretPatterns } from "../requests/record.ts";
import { maskDecoded } from "../requests/scrub.ts";
import { escapeRegExp, MAX_PASSES, REDACTED, type TextRedaction, textForms } from "./redaction.ts";

/** One secret's pattern: the Send Log's encodings plus the JSON-escaped forms Turn text carries. */
const sourceOf = (secret: string) =>
  [
    ...secretPatterns([secret]).map((pattern) => pattern.source),
    ...textForms([secret]).map(escapeRegExp),
  ].join("|");

/** The literal forms a streamed tail may be the start of. */
const formsOf = (secret: string) => [
  ...textForms([secret]),
  ...base64Forms(secret),
  ...enumeratedForms(secret),
];

/** Redaction for `secrets`, or null when there are none. */
export const sessionRedaction = (secrets: ReadonlyArray<string>): TextRedaction | null => {
  const unique = [...new Set(secrets.filter((secret) => secret !== ""))].sort(
    (a, b) => b.length - a.length
  );

  if (unique.length === 0) return null;

  const sources = unique.map(sourceOf);
  // The marker comes first so a secret inside an earlier marker is left alone.
  const pattern = new RegExp([escapeRegExp(REDACTED), ...sources].join("|"), "g");
  const holders = sources.map((source) => new RegExp(source));
  const holdsSecret = (decoded: string) => holders.some((holder) => holder.test(decoded));

  const once = (text: string) =>
    maskDecoded(text.replace(pattern, REDACTED), holdsSecret, REDACTED);

  const text = (input: string) => {
    let current = input;

    for (let pass = 0; pass < MAX_PASSES; pass++) {
      const next = once(current);

      if (next === current) return current;
      current = next;
    }

    return current;
  };

  return { text, forms: [...new Set(unique.flatMap(formsOf))] };
};
