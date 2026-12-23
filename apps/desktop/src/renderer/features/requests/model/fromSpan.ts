/**
 * "Open as Request" from a Trace no Send started (DESIGN.md, Traces → Trace bar): a draft rebuilt
 * from its root HTTP server Span. Span text is untrusted, so none of it may become a `{{variable}}`.
 */
import { HttpMethod, type Span, type TraceAttributes } from "@polaris/protocol";
import { Predicate, Schema } from "effect";
import { type Draft, draftFromAdHoc } from "./draft.ts";

const isMethod = Schema.is(HttpMethod);

/** The first of `keys` that has a value, as text; ports arrive as numbers or strings. */
const read = (attributes: TraceAttributes, ...keys: ReadonlyArray<string>): string | null => {
  for (const key of keys) {
    const value = attributes[key];

    if (Predicate.isNumber(value)) return String(value);

    if (Predicate.isString(value) && value.trim() !== "") return value.trim();
  }

  return null;
};

/** The URL parser leaves braces in a query, where `{{$dotenv NAME}}` would resolve to a secret. */
const inert = (text: string) => text.replaceAll("{", "%7B").replaceAll("}", "%7D");

const parsed = (url: string): URL | null => {
  try {
    const at = new URL(url);

    return at.protocol === "http:" || at.protocol === "https:" ? at : null;
  } catch {
    return null;
  }
};

/** `host:port` as the Span names its server, or null; an IPv6 address gets its brackets. */
const authorityOf = (attributes: TraceAttributes): string | null => {
  const host = read(attributes, "server.address", "net.host.name");

  if (host === null) return read(attributes, "http.host");
  const name = /^[^[].*:.*:/.test(host) || host.startsWith("::") ? `[${host}]` : host;
  const port = read(attributes, "server.port", "net.host.port");

  return port === null ? name : `${name}:${port}`;
};

const targetOf = (attributes: TraceAttributes): string | null => {
  const path = read(attributes, "url.path");

  if (path === null) return read(attributes, "http.target");
  const query = read(attributes, "url.query")?.replace(/^\?/, "") ?? "";

  return query === "" ? path : `${path}?${query}`;
};

/** The URL the Span served; under `{{base}}` when it kept no server, null when it kept no path. */
const urlOf = (attributes: TraceAttributes): string | null => {
  const whole = parsed(read(attributes, "url.full", "http.url") ?? "");

  if (whole !== null) return inert(whole.href);
  const target = targetOf(attributes);

  if (target === null || !target.startsWith("/")) return null;
  const authority = authorityOf(attributes);
  const scheme = read(attributes, "url.scheme", "http.scheme") ?? "http";
  const served = parsed(`${scheme}://${authority ?? "base"}${target}`);

  if (served === null) return null;

  return inert(authority === null ? `${served.pathname}${served.search}` : served.href).replace(
    /^\//,
    "{{base}}/"
  );
};

const HEADER = "http.request.header.";

/** Of the original connection, its body or its Trace: wrong on a new request. */
const NOT_RESENT = new Set([
  "host",
  "connection",
  "content-length",
  "transfer-encoding",
  "keep-alive",
  "upgrade",
  "te",
  "trailer",
  "expect",
  "traceparent",
  "tracestate",
]);

const NAME = /^[\w!#$%&'*+.^`|~-]+$/;

/** A redacted value isn't the header's, and a brace pair would be read as a variable. */
const sendable = (value: string) =>
  !value.includes("[redacted]") && !value.includes("{{") && !/\p{Cc}/u.test(value);

const headerValue = (value: TraceAttributes[string]): string | null => {
  if (Predicate.isString(value)) return value;

  return Array.isArray(value) && value.length > 0 && value.every(Predicate.isString)
    ? value.join(", ")
    : null;
};

const headersOf = (attributes: TraceAttributes) =>
  Object.entries(attributes).flatMap(([key, held]) => {
    if (!key.startsWith(HEADER)) return [];
    // Older conventions write `content_type` for `content-type`.
    const name = key.slice(HEADER.length).toLowerCase().replaceAll("_", "-");
    const value = headerValue(held);

    return value !== null && NAME.test(name) && !NOT_RESENT.has(name) && sendable(value)
      ? [{ name, value }]
      : [];
  });

/** The part of a Span a Request is rebuilt from. */
export type ServedSpan = Pick<Span, "kind" | "attributes">;

/**
 * The Request an HTTP server Span served, marked incomplete and named apart from `taken` (the
 * new-request file's names); null for any other Span.
 */
export const draftFromSpan = (span: ServedSpan, taken: ReadonlySet<string>): Draft | null => {
  if (span.kind !== "server") return null;
  const method = read(span.attributes, "http.request.method", "http.method")?.toUpperCase();
  const url = urlOf(span.attributes);

  if (url === null || !isMethod(method)) return null;

  return {
    ...draftFromAdHoc({ method, url, headers: headersOf(span.attributes) }, taken),
    incomplete: true,
  };
};
