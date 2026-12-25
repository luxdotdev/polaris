/** Shape-based redaction for the Send Log, after known secrets are masked: credentials nobody declared. */
import { Option, Predicate, Schema } from "effect";
import { MAX_PERCENT_LAYERS } from "./decodedRuns.ts";
import { redactNamed, redactText, redactUrls, sensitive } from "../traces/redact.ts";

const REDACTED = "[redacted]";

type Json = typeof Schema.Json.Type;

const parseJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json));

const isObject = (value: Json): value is { readonly [key: string]: Json } =>
  Predicate.isObject(value) && !Array.isArray(value);

// An OAuth token request: its `code` buys a token, and `code_verifier` proves who asked.
const grantSecret = /^(?:code|code_?verifier|device_?code|assertion|client_?assertion)$/i;

const isGrant = (value: { readonly [key: string]: Json }): boolean =>
  Object.hasOwn(value, "grant_type") || Object.hasOwn(value, "grantType");

const nameField = /^(?:name|key|header|header_?name|field|param|parameter|variable|env|k)$/i;

const valueField = /^(?:value|val|v|header_?value)$/i;

// `{"name":"password","value":"x"}`: the redactor would hide the value as text, and break the JSON.
const namesSecret = (value: { readonly [key: string]: Json }): boolean =>
  Object.entries(value).some(
    ([key, child]) => nameField.test(key) && Predicate.isString(child) && sensitive(child)
  );

const isEmpty = (value: Json): boolean =>
  value === null || value === "" || Predicate.isBoolean(value);

// `["password", "x"]` and argv's `"--password", "x"`, as `redactText` reads them.
const scrubItem = (child: Json, items: ReadonlyArray<Json>, index: number): Json => {
  const name = items[index - 1];

  const named =
    Predicate.isString(name) && (index === 1 || name.startsWith("-")) && sensitive(name);

  return named && Predicate.isString(child) && child !== "" ? REDACTED : scrubJson(child);
};

// `{"pin":1234}`, as the redactor reads it in text (V-529).
const scrubNamed = (key: string, child: Json): Json => {
  const plain = Predicate.isNumber(child) ? String(child) : child;

  return (Predicate.isString(plain) ? redactNamed(key, plain) : undefined) ?? scrubJson(child);
};

/** Values under credential keys become the marker; every other string goes through redactText. */
const scrubJson = (value: Json): Json => {
  if (Predicate.isString(value)) return redactText(value);

  if (Array.isArray(value)) {
    const items: ReadonlyArray<Json> = value;

    return items.map((child, index) => scrubItem(child, items, index));
  }

  if (!isObject(value)) return value;

  const grant = isGrant(value);
  const named = namesSecret(value);

  const secret = (key: string) =>
    sensitive(key) || (grant && grantSecret.test(key)) || (named && valueField.test(key));

  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [
      key,
      secret(key) && !isEmpty(child) ? REDACTED : scrubNamed(key, child),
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

const decoded = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

// Whether a text, or a percent-decoding of it, has a credential-shaped part.
const holdsSecret = (text: string): boolean => {
  let plain = text;

  for (let layer = 0; layer < MAX_PERCENT_LAYERS; layer++) {
    const next = decoded(plain);

    if (next === plain) return false;
    plain = next;

    if (redactText(plain) !== plain) return true;
  }

  return false;
};

/** A segment with its credential-shaped part redacted, or whole when only its decoding has one. */
const scrubSegment = (segment: string) => {
  const redacted = redactText(segment);

  return holdsSecret(redacted) ? REDACTED : redacted;
};

/** Stands for the scheme and host that the URL rules need before a path or a query. */
const BASE = "https://x";

const hasScheme = /^[a-z][a-z\d+.-]*:[/\\]{2}/i;

// A login of a URL in the path spans segments, so the URL rules read it before the path is split.
const scrubWhole = (url: string): string => {
  if (hasScheme.test(url)) return redactUrls(url);
  const lead = /^[/?#]/.test(url) ? BASE : `${BASE}/`;

  return redactUrls(lead + url).slice(lead.length);
};

/** A URL path (or whole URL) with credential-shaped segments redacted; `/` and `\\` both separate. */
export const scrubPath = (given: string): string => {
  const url = scrubWhole(given);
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

/** A URL, or its path and query, with credential-shaped segments, and credentials in its query, redacted. */
export const scrubPathAndQuery = (url: string): string => {
  const scrubbed = scrubPath(url);
  const at = scrubbed.search(/[?#]/);

  // On its own: a quote in the path ends the URL that the rules above read.
  return at < 0 ? scrubbed : scrubbed.slice(0, at) + scrubWhole(scrubbed.slice(at));
};
