/**
 * Private file persistence, Installation ID storage, and HTTP helper for Desktop main-process
 * Diagnostics (ADR 0142, ENG-1386).
 */
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  createInstallationIdentity,
  InstallationIdentityPublic,
  resetInstallationIdentity,
  type InstallationId,
  type InstallationIdentityStore,
  type InstallationKeyPair,
} from "@polaris/telemetry/identity";
import { Option, Schema } from "effect";
import type { InternetFetch } from "../../net.ts";

const missingFile = Schema.is(Schema.Struct({ code: Schema.Literal("ENOENT") }));

export const readPrivateFile = (path: string, maxBytes: number): string | undefined => {
  try {
    if (statSync(path).size <= maxBytes) return readFileSync(path, "utf8");
  } catch (error) {
    if (!missingFile(error)) throw error;
  }

  return undefined;
};

export const replacePrivateFile = (path: string, body: string): void => {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const partial = `${path}.${crypto.randomUUID()}.part`;

  try {
    writeFileSync(partial, body, { mode: 0o600, flag: "wx" });
    renameSync(partial, path);
  } finally {
    rmSync(partial, { force: true });
  }
};

const SavedIdentity = Schema.Struct({
  ...InstallationIdentityPublic.fields,
  secretKeys: Schema.Struct({
    ed25519: Schema.Uint8ArrayFromBase64Url,
    mlDsa44: Schema.Uint8ArrayFromBase64Url,
  }),
  createdAt: Schema.String,
});

const IdentityFile = Schema.fromJsonString(SavedIdentity);

const decodeIdentity = Schema.decodeUnknownSync(IdentityFile, { onExcessProperty: "error" });

const encodeIdentity = Schema.encodeSync(IdentityFile);

export interface DesktopIdentityProvider {
  readonly getOrCreate: () => Promise<InstallationKeyPair>;
  readonly reset: () => Promise<InstallationKeyPair>;
  readonly registered: (id: InstallationId) => boolean;
  readonly markRegistered: (id: InstallationId) => void;
  readonly forgetRegistration: () => void;
}

/** Per-Client Installation ID files under `<userData>/telemetry/` (mode 0600). */
export const desktopIdentityFiles = (root: string, now: () => number): DesktopIdentityProvider => {
  const keyPath = join(root, "identity.json");
  const registrationPath = join(root, "registered");

  const read = () => {
    const body = readPrivateFile(keyPath, 16_384);

    return body === undefined ? undefined : decodeIdentity(body);
  };

  const store: InstallationIdentityStore = {
    load: async () => read(),
    save: async (identity) => {
      replacePrivateFile(
        keyPath,
        encodeIdentity({ ...identity, createdAt: new Date(now()).toISOString() })
      );
    },
  };

  return {
    getOrCreate: () => createInstallationIdentity(store),
    reset: () => resetInstallationIdentity(store),
    registered: (id) => readPrivateFile(registrationPath, 32) === id,
    markRegistered: (id) => replacePrivateFile(registrationPath, id),
    forgetRegistration: () => rmSync(registrationPath, { force: true }),
  };
};

const notRegisteredBody = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ code: Schema.Literal("not_registered") }))
);

const decodeChunk = Schema.decodeUnknownSync(Schema.Uint8Array);

const PERMANENT_FAILURE = new Set([400, 401, 403, 409, 413, 422]);

export type TelemetryPostResult =
  | { readonly outcome: "accepted" | "discard" | "not-registered" }
  | { readonly outcome: "retry"; readonly retryAfterMs: number };

const parseRetryAfter = (value: string | null, now: number): number => {
  if (value === null) return 0;
  const delay = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now;

  return Number.isFinite(delay) ? Math.max(0, delay) : 0;
};

export const readBoundedResponseText = async (
  response: Response,
  maxBytes: number
): Promise<string | null> => {
  const reader = response.body?.getReader();

  if (reader === undefined) return "";
  const decoder = new TextDecoder();
  let text = "";
  let total = 0;

  try {
    for (;;) {
      const part = await reader.read();

      if (part.done) return text + decoder.decode();
      const chunk = decodeChunk(part.value);
      total += chunk.byteLength;

      if (total > maxBytes) return null;
      text += decoder.decode(chunk, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
};

export const postTelemetryJson = async (
  request: InternetFetch,
  url: string,
  body: string,
  signal: AbortSignal,
  now: number,
  checkRegistration = false
): Promise<TelemetryPostResult> => {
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

    if (checkRegistration && response.status === 401) {
      const text = await readBoundedResponseText(response, 1_024);

      if (text !== null && Option.isSome(notRegisteredBody(text))) {
        return { outcome: "not-registered" };
      }

      return { outcome: "discard" };
    }

    if (!response.bodyUsed) void response.body?.cancel().catch(() => {});

    if (response.status === 204) return { outcome: "accepted" };

    if (PERMANENT_FAILURE.has(response.status)) return { outcome: "discard" };

    return {
      outcome: "retry",
      retryAfterMs: parseRetryAfter(response.headers.get("retry-after"), now),
    };
  } catch {
    return { outcome: "retry", retryAfterMs: 0 };
  } finally {
    clearTimeout(timer);
  }
};
