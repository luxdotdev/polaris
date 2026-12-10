/** Shape-based redaction for the Send Log, after known secrets are masked: credentials nobody declared. */
import { Option, Predicate, Schema } from "effect";
import { redactText, sensitive } from "../traces/redact.ts";

const REDACTED = "[redacted]";

type Json = typeof Schema.Json.Type;

const parseJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json));

const isObject = (value: Json): value is { readonly [key: string]: Json } =>
  Predicate.isObject(value) && !Array.isArray(value);

/** Values under credential keys become the marker; every other string goes through redactText. */
const scrubJson = (value: Json): Json => {
  if (Predicate.isString(value)) return redactText(value);

  if (Array.isArray(value)) return value.map(scrubJson);

  if (!isObject(value)) return value;

  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [
      key,
      sensitive(key) && child !== null && child !== "" ? REDACTED : scrubJson(child),
    ])
  );
};

/** A body with credential-shaped values redacted; JSON stays valid JSON. */
export const scrubBody = (body: string): string =>
  parseJson(body).pipe(
    Option.map((parsed) => {
      const scrubbed = scrubJson(parsed);

      // Unchanged parsed JSON may still hide a duplicate key's earlier value; the raw text decides.
      return JSON.stringify(scrubbed) === JSON.stringify(parsed)
        ? redactText(body)
        : JSON.stringify(scrubbed);
    }),
    Option.getOrElse(() => redactText(body))
  );

const decoded = (segment: string) => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
};

/** A segment with its credential-shaped part redacted, or whole when only its decoding has one. */
const scrubSegment = (segment: string) => {
  const redacted = redactText(segment);
  const plain = decoded(redacted);

  return redactText(plain) === plain ? redacted : REDACTED;
};

/** A URL path (or whole URL) with credential-shaped segments redacted; `/` and `\\` both separate. */
export const scrubPath = (url: string): string => {
  const end = url.search(/[?#]/);
  const head = end < 0 ? url : url.slice(0, end);
  const origin = /^[a-z][a-z\d+.-]*:[/\\]{2}[^/\\]*/i.exec(head)?.[0] ?? "";

  const path = head
    .slice(origin.length)
    .split(/([/\\]|%2[fF]|%5[cC])/)
    .map((part, index) => (index % 2 === 1 ? part : scrubSegment(part)))
    .join("");

  return `${origin}${path}${end < 0 ? "" : url.slice(end)}`;
};

/** A maximal base64 or base64url run long enough to hold a short secret. */
const BASE64_RUN = /[A-Za-z0-9+/_-]{8,}={0,2}/g;

/** What ends a run of URL-ish text; kept by split so the text rejoins unchanged. */
const RUN_BOUNDARY = /([\s"<>]+)/;

const PERCENT_ESCAPE = /%[0-9A-Fa-f]{2}/;

/** Percent escapes become bytes; literal text stays its own UTF-8 bytes. */
const percentDecoded = (run: string) =>
  Buffer.concat(
    run
      .split(/(%[0-9A-Fa-f]{2})/)
      .map((part, index) =>
        index % 2 === 1
          ? Buffer.from([Number.parseInt(part.slice(1), 16)])
          : Buffer.from(part, "utf8")
      )
  ).toString("utf8");

/** The run decoded from each of its first four offsets, so one embedded off a quantum boundary is read too. */
const base64Decodings = (run: string) => {
  const standard = run.replaceAll("-", "+").replaceAll("_", "/");

  return [0, 1, 2, 3].map((offset) =>
    Buffer.from(standard.slice(offset), "base64").toString("utf8")
  );
};

/** Whether a percent-decoded run holds a secret, directly or in base64 inside it (`%2F`, `%2B`). */
const percentHolds = (run: string, holdsSecret: (decoded: string) => boolean) => {
  const once = percentDecoded(run);

  return [once, percentDecoded(once)].some(
    (decoded) =>
      holdsSecret(decoded) ||
      [...decoded.matchAll(BASE64_RUN)].some((match) => base64Decodings(match[0]).some(holdsSecret))
  );
};

/**
 * `text` with every run whose decoded form still holds a secret replaced by `mask`: percent
 * escapes in any mix (decoded twice), and base64 that encloses a secret among other bytes.
 */
export const maskDecoded = (
  text: string,
  holdsSecret: (decoded: string) => boolean,
  mask: string
): string =>
  text
    .split(RUN_BOUNDARY)
    .map((run) => (PERCENT_ESCAPE.test(run) && percentHolds(run, holdsSecret) ? mask : run))
    .join("")
    .replace(BASE64_RUN, (run) => (base64Decodings(run).some(holdsSecret) ? mask : run));

/** Where `maskDecoded` would mask in `text`: percent and base64 runs whose decoding holds a secret. */
export const decodedRanges = (
  text: string,
  holdsSecret: (decoded: string) => boolean
): Array<{ start: number; end: number }> => {
  const ranges: Array<{ start: number; end: number }> = [];
  let offset = 0;

  for (const run of text.split(RUN_BOUNDARY)) {
    if (PERCENT_ESCAPE.test(run) && percentHolds(run, holdsSecret))
      ranges.push({ start: offset, end: offset + run.length });

    offset += run.length;
  }

  for (const match of text.matchAll(BASE64_RUN))
    if (base64Decodings(match[0]).some(holdsSecret))
      ranges.push({ start: match.index, end: match.index + match[0].length });

  return ranges;
};
