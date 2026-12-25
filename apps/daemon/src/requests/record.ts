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
import { byteListRanges, byteListTails, byteText } from "../secrets/byteLists.ts";
import { heldTail, redactDeep, textForms, type TextRedaction } from "../secrets/redaction.ts";
import { redactViews, type ViewMatchers } from "../secrets/textViews.ts";
import { redactNamed, redactText, redactUrls, sensitive } from "../traces/redact.ts";
import { MASK } from "./format/index.ts";
import { maskDecoded } from "./decodedRuns.ts";
import { scrubBody, scrubPath, scrubPathAndQuery } from "./scrub.ts";
import {
  base64Forms,
  encodedForms,
  enumeratedForms,
  MIN_SUBSTRING_LENGTH,
  patternsOf,
  secretPatterns,
} from "./secretForms.ts";
import { withParts } from "./secretParts.ts";
import type { WireResponse } from "./transmit.ts";

export interface Masker {
  readonly text: (text: string) => string;
  readonly url: (url: string) => string;
  readonly headers: (headers: ReadonlyArray<HttpHeader>) => HttpHeader[];
  /** A URL path and query, with segments and parameters that look like credentials replaced. */
  readonly path: (path: string) => string;
  /** A body: its text masked, and, when it is JSON, its decoded strings too. */
  readonly body: (body: string) => string;
  /** A body cut at the cap: masked, and a tail that may begin a secret masked too. */
  readonly truncatedBody: (body: string) => string;
}

const parseJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json));

/** A raw mask can replace numeric bytes or JSON punctuation. Redact the original tree instead. */
const structuredBody = (value: string, text: (value: string) => string) =>
  parseJson(value).pipe(
    Option.map((parsed) => {
      const scrubbed = scrubBody(JSON.stringify(redactDeep(parsed, text)));

      // A match that spans JSON syntax may not survive the walk; never restore that text.
      return text(scrubbed) === scrubbed && Option.isSome(parseJson(scrubbed))
        ? scrubbed
        : JSON.stringify(MASK);
    })
  );

/** What the text without whitespace is searched for: long secrets, and their encodings wrapped or not. */
const compactMatchers = (secrets: ReadonlyArray<string>): ViewMatchers => {
  const long = secrets.filter((secret) => secret.length >= MIN_SUBSTRING_LENGTH);
  const patterns = secretPatterns(long);

  return {
    patterns: patternsOf(patterns.map((pattern) => pattern.source)),
    literals: long.flatMap(encodedForms),
    bytes: long.map(byteText),
    holdsSecret: (decoded) => patterns.some((pattern) => decoded.search(pattern) >= 0),
  };
};

/**
 * Resolved secrets become the mask, also when quoted, escaped or dumped; then `live` (the Host's
 * live Secret Request values) and the trace redactor's URL and header-name rules run.
 */
export const masker = (given: ReadonlyArray<string>, live: TextRedaction | null = null): Masker => {
  const secrets = withParts(given);
  const patterns = secretPatterns(secrets);

  const replaced = (value: string) =>
    patterns.reduce((out, pattern) => out.replace(pattern, MASK), value);

  const holdsSecret = (decoded: string) => patterns.some((pattern) => decoded.search(pattern) >= 0);

  const views: ViewMatchers = {
    patterns: patternsOf(patterns.map((pattern) => pattern.source)),
    holdsSecret,
  };

  const compact = compactMatchers(secrets);

  const own = (value: string) =>
    patterns.length === 0
      ? value
      : redactViews(
          maskDecoded(replaced(value), holdsSecret, MASK),
          views,
          compact,
          MASK,
          byteListRanges
        );

  const text = (value: string) => (live === null ? own(value) : live.text(own(value)));

  const headerValue = (name: string, value: string) => {
    if (sensitive(name) && value !== "") return MASK;
    const masked = text(value);

    return redactNamed(name, masked) === undefined ? redactText(masked) : MASK;
  };

  const body = (value: string) => {
    const masked = text(value);

    return parseJson(masked).pipe(
      Option.map((parsed) => {
        const deep = redactDeep(parsed, text);

        return scrubBody(
          JSON.stringify(deep) === JSON.stringify(parsed) ? masked : JSON.stringify(deep)
        );
      }),
      Option.orElse(() => (masked === value ? Option.none() : structuredBody(value, text))),
      Option.getOrElse(() => scrubBody(masked))
    );
  };

  const forms = [
    ...new Set([
      ...secrets.flatMap((s) => [...enumeratedForms(s), ...base64Forms(s), ...encodedForms(s)]),
      ...(live?.forms ?? []),
    ]),
  ];

  const literals = [...textForms(secrets), ...secrets.map(byteText), ...(live?.literals ?? [])];

  const truncatedBody = (value: string) => {
    const masked = body(value);

    const tail =
      forms.length === 0 ? 0 : heldTail(masked, { forms, literals, readByteTails: byteListTails });

    return tail === 0 ? masked : `${masked.slice(0, masked.length - tail)}${MASK}`;
  };

  return {
    text,
    truncatedBody,
    url: (url) => redactUrls(scrubPath(text(url))),
    path: (path) => scrubPathAndQuery(text(path)),
    headers: (headers) =>
      headers.map(({ name, value }) => ({
        name: redactText(text(name)),
        value: headerValue(name, value),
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
