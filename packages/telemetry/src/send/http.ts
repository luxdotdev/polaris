import { Option, Schema } from "effect";

const notRegistered = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ code: Schema.Literal("not_registered") }))
);

/** `fetch`, or a narrower one such as Electron's `net.fetch` behind the system proxy. */
export type TelemetryFetch = (url: string, init: RequestInit) => Promise<Response>;

export type DeliveryResult =
  | { readonly outcome: "accepted" | "discard" | "not-registered" }
  | { readonly outcome: "retry"; readonly retryAfterMs: number; readonly rateLimited: boolean };

const retryAfter = (value: string | null, now: number) => {
  if (value === null) return 0;
  const delay = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now;

  return Number.isFinite(delay) ? Math.max(0, delay) : 0;
};

const missingRegistration = async (response: Response) => {
  const reader = response.body?.getReader();

  if (reader === undefined) return false;
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;

  try {
    for (;;) {
      const part = await reader.read();

      if (part.done) return Option.isSome(notRegistered(text + decoder.decode()));
      const chunk = decodeChunk(part.value);
      bytes += chunk.byteLength;

      if (bytes > 1024) return false;
      text += decoder.decode(chunk, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
};

const decodeChunk = Schema.decodeUnknownSync(Schema.Uint8Array);

const permanentFailure = new Set([400, 401, 403, 409, 413, 422]);

export const postTelemetry = async (
  request: TelemetryFetch,
  url: string,
  body: string,
  signal: AbortSignal,
  now: number,
  checkRegistration = false
): Promise<DeliveryResult> => {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), 10_000);

  try {
    signal.throwIfAborted();

    const response = await request(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.any([signal, timeout.signal]),
    });

    if (checkRegistration && response.status === 401 && (await missingRegistration(response)))
      return { outcome: "not-registered" };

    if (!response.bodyUsed) void response.body?.cancel().catch(() => {});

    if (response.status === 204) return { outcome: "accepted" };

    if (permanentFailure.has(response.status)) return { outcome: "discard" };

    return {
      outcome: "retry",
      rateLimited: response.status === 429,
      retryAfterMs: retryAfter(response.headers.get("retry-after"), now),
    };
  } catch {
    return { outcome: "retry", retryAfterMs: 0, rateLimited: false };
  } finally {
    clearTimeout(timer);
  }
};
