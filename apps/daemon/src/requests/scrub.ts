/** Shape-based redaction for the Send Log, after known secrets are masked: credentials nobody declared. */
import { Option, Predicate, Schema } from "effect";
import { redactText, redactUrls, sensitive } from "../traces/redact.ts";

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

/** The URL rules need a scheme; only the query and fragment after this stand-in are scrubbed. */
const QUERY_BASE = "https://x/";

/** A URL path with credential-shaped segments, and credentials in its query, redacted. */
export const scrubPathAndQuery = (path: string): string => {
  const scrubbed = scrubPath(path);
  const at = scrubbed.search(/[?#]/);

  return at < 0
    ? scrubbed
    : scrubbed.slice(0, at) + redactUrls(QUERY_BASE + scrubbed.slice(at)).slice(QUERY_BASE.length);
};
