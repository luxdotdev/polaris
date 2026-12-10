import { Option, Schema } from "effect";
import {
  REGISTRATION_POW_HEADER,
  REGISTRATION_POW_STATUS,
  RegistrationDifficulty,
} from "../identity/difficulty.ts";
import type { InstallationIdentityPublic, InstallationProofOfWork } from "../identity/wire.ts";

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

const retry = (response?: Response, now = 0): DeliveryResult => ({
  outcome: "retry",
  rateLimited: response?.status === 429,
  retryAfterMs: retryAfter(response?.headers.get("retry-after") ?? null, now),
});

const classify = async (
  response: Response,
  now: number,
  checkRegistration: boolean
): Promise<DeliveryResult> => {
  if (checkRegistration && response.status === 401 && (await missingRegistration(response)))
    return { outcome: "not-registered" };

  if (response.status === 204) return { outcome: "accepted" };

  if (permanentFailure.has(response.status)) return { outcome: "discard" };

  return retry(response, now);
};

const postJson = async <A>(
  request: TelemetryFetch,
  url: string,
  body: string,
  signal: AbortSignal,
  interpret: (response: Response) => A | Promise<A>
): Promise<A | DeliveryResult> => {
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

    try {
      return await interpret(response);
    } finally {
      if (!response.bodyUsed) void response.body?.cancel().catch(() => {});
    }
  } catch {
    return retry();
  } finally {
    clearTimeout(timer);
  }
};

export const postTelemetry = (
  request: TelemetryFetch,
  url: string,
  body: string,
  signal: AbortSignal,
  now: number,
  checkRegistration = false
): Promise<DeliveryResult> =>
  postJson(request, url, body, signal, (response) => classify(response, now, checkRegistration));

const isRegistrationDifficulty = Schema.is(RegistrationDifficulty);

type StrongerProof = { readonly outcome: "stronger-proof"; readonly bits: number };

interface RegistrationWork {
  readonly savedProof: InstallationProofOfWork | undefined;
  readonly solve: (bits: number) => Promise<InstallationProofOfWork | undefined>;
}

/** Diagnostics can register with the base proof; only the Report queue starts raised work. */
export const postRegistration = async (
  request: TelemetryFetch,
  url: string,
  { installationId, publicKeys, pow }: InstallationIdentityPublic,
  signal: AbortSignal,
  now: () => number,
  work?: RegistrationWork
): Promise<DeliveryResult> => {
  const proof = work?.savedProof ?? pow;

  const body = (candidate: InstallationProofOfWork) =>
    JSON.stringify({ installationId, publicKeys, pow: candidate });

  const first = await postJson<DeliveryResult | StrongerProof>(
    request,
    url,
    body(proof),
    signal,
    (response) => {
      const bits = Number(response.headers.get(REGISTRATION_POW_HEADER));

      if (
        response.status === REGISTRATION_POW_STATUS &&
        isRegistrationDifficulty(bits) &&
        bits > proof.difficultyBits
      )
        return { outcome: "stronger-proof", bits };

      return classify(response, now(), false);
    }
  );

  if (first.outcome !== "stronger-proof") return first;

  if (work === undefined || signal.aborted) return retry();
  const stronger = await work.solve(first.bits);

  return stronger === undefined
    ? retry()
    : postTelemetry(request, url, body(stronger), signal, now());
};
