import { Schema } from "effect";
import { apiError } from "../../../../../lib/api-error";

export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

export const rejected = (status: number, code: string, error: string, fix: string) =>
  apiError({ status, code, error, fix });

export const unavailable = () =>
  apiError({
    status: 503,
    code: "telemetry_unavailable",
    error: "Product Telemetry is temporarily unavailable.",
    fix: "Retry after the number of seconds in Retry-After.",
    headers: { "Retry-After": "60" },
  });

export const accepted = () =>
  new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });

export const notRegistered = () =>
  rejected(
    401,
    "not_registered",
    "The Installation ID is not registered.",
    "Register the Installation ID first."
  );

export const badSignature = () =>
  rejected(
    401,
    "bad_signature",
    "The hybrid signatures did not verify.",
    "Sign the request with the registered keys."
  );

const tooLarge = () =>
  rejected(
    413,
    "body_too_large",
    "The request body exceeds the size limit.",
    "Send a smaller request."
  );

const badBody = () =>
  rejected(
    400,
    "invalid_body",
    "The body does not match the Product Telemetry schema.",
    "Send only the declared fields as UTF-8 JSON."
  );

async function readBody(request: Pick<Request, "headers" | "body">, maxBytes: number) {
  if (Number(request.headers.get("content-length")) > maxBytes) return tooLarge();
  const reader = request.body?.getReader();

  if (reader === undefined) return badBody();

  const decoder = new TextDecoder("utf-8", { fatal: true });
  let length = 0;
  let text = "";

  try {
    for (;;) {
      const chunk = await reader.read();

      if (chunk.done) return text + decoder.decode();
      length += chunk.value.byteLength;

      if (length > maxBytes) return tooLarge();
      text += decoder.decode(chunk.value, { stream: true });
    }
  } catch {
    return badBody();
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export async function decodeBody<A>(
  request: Pick<Request, "headers" | "body">,
  maxBytes: number,
  schema: Schema.Codec<A, unknown>
) {
  const text = await readBody(request, maxBytes);

  if (text instanceof Response) return text;

  try {
    return Schema.decodeUnknownSync(Schema.fromJsonString(schema), { onExcessProperty: "error" })(
      text
    );
  } catch {
    return badBody();
  }
}

export const rateLimited = (seconds = 60) =>
  apiError({
    status: 429,
    code: "rate_limited",
    error: "Too many Product Telemetry requests.",
    fix: "Retry after the number of seconds in Retry-After.",
    headers: { "Retry-After": String(seconds) },
  });

export const secondsUntilTomorrow = (time: number) => 86_400 - (Math.floor(time / 1_000) % 86_400);

export type Admission = (
  headers: Headers,
  route: "register" | "reports" | "profiles" | "crashes"
) => Promise<boolean>;

export function guarded(
  admit: Admission,
  route: Parameters<Admission>[1],
  handle: (request: Request) => Promise<Response>
) {
  return async (request: Request) => {
    try {
      if (await admit(request.headers, route)) return await handle(request);

      return rateLimited();
    } catch {
      return unavailable();
    }
  };
}
