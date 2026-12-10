/** A Send as the Send Log keeps it: resolved secrets masked, sensitive headers hidden, bodies capped. */
import {
  SEND_BODY_CAP_BYTES,
  Send,
  type HttpHeader,
  type HttpMethod,
  type RequestRef,
  type SendAuthor,
  type SendOutcome,
} from "@polaris/protocol";
import { Option, Schema } from "effect";
import { pendingTail, redactDeep, type TextRedaction } from "../secrets/redaction.ts";
import { redactViews, type ViewMatchers } from "../secrets/textViews.ts";
import { redactText, redactUrls, sensitive } from "../traces/redact.ts";
import { MASK } from "./format/index.ts";
import { maskDecoded, scrubBody, scrubPath } from "./scrub.ts";
import type { WireResponse } from "./transmit.ts";

export interface Masker {
  readonly text: (text: string) => string;
  readonly url: (url: string) => string;
  readonly headers: (headers: ReadonlyArray<HttpHeader>) => HttpHeader[];
  /** A URL path, with segments that look like credentials replaced. */
  readonly path: (path: string) => string;
  /** A body: its text masked, and, when it is JSON, its decoded strings too. */
  readonly body: (body: string) => string;
  /** A body cut at the cap: masked, and a tail that may begin a secret masked too. */
  readonly truncatedBody: (body: string) => string;
}

/** A secret's whole value in base64, unpadded base64 and base64url. */
export const base64Forms = (secret: string) => {
  const standard = Buffer.from(secret, "utf8").toString("base64");
  const url = Buffer.from(secret, "utf8").toString("base64url");

  return [standard, standard.replace(/=+$/, ""), url];
};

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** `n` as `width` hex digits, each letter in either case. */
const hex = (n: number, width: number) =>
  n
    .toString(16)
    .padStart(width, "0")
    .split("")
    .map((digit) => (/[a-f]/.test(digit) ? `[${digit}${digit.toUpperCase()}]` : digit))
    .join("");

const NAMED_ENTITIES = new Map([
  ["'", "&apos;"],
  ['"', "&quot;"],
  ["&", "&amp;"],
  ["<", "&lt;"],
  [">", "&gt;"],
]);

/** Every way one character may be written: literal, percent (once or twice), JSON or HTML escaped. */
const characterPattern = (char: string) => {
  const point = char.codePointAt(0) ?? 0;
  const json = JSON.stringify(char).slice(1, -1);
  const units = Array.from({ length: char.length }, (_, i) => char.charCodeAt(i));

  const forms = [
    escapeRegExp(char),
    [...Buffer.from(char, "utf8")].map((byte) => `%(?:25)?${hex(byte, 2)}`).join(""),
    units.map((unit) => `\\\\u${hex(unit, 4)}`).join(""),
    `&#0*${point};`,
    `&#[xX]0*${hex(point, 1)};`,
    ...(json.length === 2 ? [escapeRegExp(json)] : []),
    ...(char === "/" ? ["\\\\/"] : []),
    ...(char === " " ? ["\\+"] : []),
    ...(NAMED_ENTITIES.has(char) ? [NAMED_ENTITIES.get(char)] : []),
  ];

  return `(?:${forms.join("|")})`;
};

/** Characters with a form that starts like another's, so each one multiplies backtracking. */
const AMBIGUOUS = /[%\\&]/g;

const MAX_AMBIGUOUS = 3;

const strictPercent = (text: string) =>
  encodeURIComponent(text).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  );

const unicodeEscape = (unit: string) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`;

const jsonForm = (text: string) => JSON.stringify(text).slice(1, -1);

const htmlForms = (text: string) => [
  Array.from(text, (char) => `&#${char.codePointAt(0)};`).join(""),
  Array.from(text, (char) => `&#x${char.codePointAt(0)?.toString(16)};`).join(""),
  Array.from(text, (char) => NAMED_ENTITIES.get(char) ?? char).join(""),
  text.replaceAll("&", "&amp;").replaceAll("'", "&#39;").replaceAll('"', "&#34;"),
];

/** Whole-value forms, for a secret too ambiguous for the per-character pattern. */
export const enumeratedForms = (secret: string) => {
  const percent = [encodeURIComponent(secret), strictPercent(secret), encodeURI(secret)];
  const json = jsonForm(secret);

  return [secret, ...percent, ...percent.map(encodeURIComponent)]
    .flatMap((form) => [
      form,
      form.replace(/%20/g, "+"),
      form.replace(/%[0-9A-F]{2}/g, (escape) => escape.toLowerCase()),
    ])
    .concat(json, json.replaceAll("/", "\\/"), json.replace(/[\u0080-\uffff]/g, unicodeEscape))
    .concat(htmlForms(secret));
};

/** One secret as it may reach the wire or an echo, matched in linear time. */
const onePattern = (secret: string) => {
  const literal = [...new Set(base64Forms(secret))].map(escapeRegExp);

  // Whole code points, so a character outside the BMP keeps both its UTF-16 units together.
  const characters =
    (secret.match(AMBIGUOUS)?.length ?? 0) <= MAX_AMBIGUOUS
      ? [Array.from(secret, characterPattern).join("")]
      : [...new Set(enumeratedForms(secret))].map(escapeRegExp);

  return new RegExp([...characters, ...literal].join("|"), "g");
};

/**
 * Patterns for every secret, longest first: any mix of literal, percent-encoded, JSON- or
 * HTML-escaped characters, or the whole value in base64. Applied in order, like the old split.
 */
export const secretPatterns = (secrets: ReadonlyArray<string>): ReadonlyArray<RegExp> =>
  [...new Set(secrets.filter((secret) => secret !== ""))]
    .sort((a, b) => b.length - a.length)
    .map(onePattern);

const parseJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json));

const NOTHING: ViewMatchers = { pattern: /(?!)/g, holdsSecret: () => false };

/**
 * Resolved secrets become the mask, also when quoted, escaped or dumped; then `live` (the Host's
 * live Secret Request values) and the trace redactor's URL and header-name rules run.
 */
export const masker = (
  secrets: ReadonlyArray<string>,
  live: TextRedaction | null = null
): Masker => {
  const patterns = secretPatterns(secrets);

  const replaced = (value: string) =>
    patterns.reduce((out, pattern) => out.replace(pattern, MASK), value);

  const holdsSecret = (decoded: string) => patterns.some((pattern) => decoded.search(pattern) >= 0);

  const views: ViewMatchers = {
    pattern: new RegExp(patterns.map((pattern) => pattern.source).join("|") || "(?!)", "g"),
    holdsSecret,
  };

  const own = (value: string) =>
    patterns.length === 0
      ? value
      : redactViews(maskDecoded(replaced(value), holdsSecret, MASK), views, NOTHING, MASK);

  const text = (value: string) => (live === null ? own(value) : live.text(own(value)));

  const body = (value: string) => {
    const masked = text(value);

    return parseJson(masked).pipe(
      Option.map((parsed) => {
        const deep = redactDeep(parsed, text);

        return JSON.stringify(deep) === JSON.stringify(parsed) ? masked : JSON.stringify(deep);
      }),
      Option.getOrElse(() => masked),
      scrubBody
    );
  };

  const forms = [
    ...new Set([
      ...secrets.flatMap((s) => [...enumeratedForms(s), ...base64Forms(s)]),
      ...(live?.forms ?? []),
    ]),
  ];

  const truncatedBody = (value: string) => {
    const masked = body(value);
    const tail = pendingTail(masked, forms);

    return tail === 0 ? masked : `${masked.slice(0, masked.length - tail)}${MASK}`;
  };

  return {
    text,
    truncatedBody,
    url: (url) => redactUrls(scrubPath(text(url))),
    path: (path) => scrubPath(text(path)),
    headers: (headers) =>
      headers.map(({ name, value }) => ({
        name: redactText(text(name)),
        value: sensitive(name) && value !== "" ? MASK : redactText(text(value)),
      })),
    body,
  };
};

/** At most `cap` bytes of UTF-8; a split character becomes U+FFFD. */
export const capText = (text: string, cap = SEND_BODY_CAP_BYTES) => {
  const bytes = Buffer.from(text);

  return bytes.byteLength <= cap ? text : bytes.subarray(0, cap).toString("utf8");
};

export interface SendFacts {
  readonly id: string;
  readonly checkout: string;
  readonly ref: RequestRef | null;
  readonly environment?: string;
  readonly method: HttpMethod;
  readonly url: string;
  readonly headers: ReadonlyArray<HttpHeader>;
  readonly body?: string;
  readonly response?: WireResponse;
  readonly outcome: SendOutcome;
  readonly errorMessage?: string;
  readonly traceId: string | null;
  readonly startedAt: Date;
  readonly durationMs: number;
  readonly by: SendAuthor;
}

const responseFields = (response: WireResponse | undefined, mask: Masker) => {
  if (response === undefined) return { responseHeaders: [], responseTruncated: false };

  return {
    status: response.status,
    statusText: redactText(mask.text(response.statusText)),
    responseHeaders: mask.headers(response.headers),
    responseBody: response.truncated ? mask.truncatedBody(response.body) : mask.body(response.body),
    ...(response.truncated ? { responseBytes: response.bytes } : undefined),
    responseTruncated: response.truncated,
  };
};

export const sendRecord = (facts: SendFacts, mask: Masker) =>
  new Send({
    id: facts.id,
    checkout: facts.checkout,
    requestRef: facts.ref,
    ...(facts.environment === undefined ? undefined : { environment: facts.environment }),
    method: facts.method,
    url: mask.url(facts.url),
    requestHeaders: mask.headers(facts.headers),
    ...(facts.body === undefined ? undefined : { requestBody: capText(mask.body(facts.body)) }),
    ...responseFields(facts.response, mask),
    durationMs: Math.max(0, facts.durationMs),
    traceId: facts.traceId,
    startedAt: facts.startedAt.toISOString(),
    by: facts.by,
    outcome: facts.outcome,
    ...(facts.errorMessage === undefined
      ? undefined
      : { errorMessage: redactText(mask.text(facts.errorMessage)) }),
  });
