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
import { redactDeep } from "../secrets/redaction.ts";
import { redactText, redactUrls, sensitive } from "../traces/redact.ts";
import { MASK } from "./format/index.ts";
import type { WireResponse } from "./transmit.ts";

export interface Masker {
  readonly text: (text: string) => string;
  readonly url: (url: string) => string;
  readonly headers: (headers: ReadonlyArray<HttpHeader>) => HttpHeader[];
  /** A body: its text masked, and, when it is JSON, its decoded strings too. */
  readonly body: (body: string) => string;
}

const base64Forms = (secret: string) => {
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

/**
 * One pattern for every secret as it may reach the wire or an echo: any mix of literal,
 * percent-encoded, JSON- or HTML-escaped characters, or the whole value in base64.
 */
export const secretPattern = (secrets: ReadonlyArray<string>): RegExp | null => {
  const values = [...new Set(secrets.filter((secret) => secret !== ""))].sort(
    (a, b) => b.length - a.length
  );

  if (values.length === 0) return null;

  const alternatives = [
    // Whole code points, so a character outside the BMP keeps both its UTF-16 units together.
    ...values.map((secret) => Array.from(secret, characterPattern).join("")),
    ...[...new Set(values.flatMap(base64Forms))]
      .sort((a, b) => b.length - a.length)
      .map(escapeRegExp),
  ];

  return new RegExp(alternatives.join("|"), "g");
};

const parseJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json));

/** Resolved secrets become the mask; then the trace redactor's URL and header-name rules run. */
export const masker = (secrets: ReadonlyArray<string>): Masker => {
  const pattern = secretPattern(secrets);
  const text = (value: string) => (pattern === null ? value : value.replace(pattern, MASK));

  const body = (value: string) => {
    const masked = text(value);

    return parseJson(masked).pipe(
      Option.map((parsed) => {
        const deep = redactDeep(parsed, text);

        return JSON.stringify(deep) === JSON.stringify(parsed) ? masked : JSON.stringify(deep);
      }),
      Option.getOrElse(() => masked)
    );
  };

  return {
    text,
    url: (url) => redactUrls(text(url)),
    headers: (headers) =>
      headers.map(({ name, value }) => ({
        name: text(name),
        value: sensitive(name) && value !== "" ? MASK : text(value),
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
    statusText: mask.text(response.statusText),
    responseHeaders: mask.headers(response.headers),
    responseBody: mask.body(response.body),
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
