/**
 * JSON-RPC lines as `polaris mcp-bridge` and `polaris mcp-gateway` read them. Neither loads
 * Effect: Effect Schema would cost each process 7 MB (`harness/acp/README.md`, Cost).
 */

/** A parsed JSON value. */
export type Json =
  | null
  | boolean
  | number
  | string
  | ReadonlyArray<Json>
  | { readonly [key: string]: Json };

export type JsonObject = { readonly [key: string]: Json };

export type RpcId = string | number;

/* oxlint-disable anti-slop/no-runtime-typeof -- the one place these processes narrow JSON (above) */
/** The value `text` holds, or undefined when it isn't JSON. */
export const parseJson = (text: string): Json | undefined => {
  try {
    // SAFETY: JSON.parse returns only JSON values.
    return JSON.parse(text) as Json;
  } catch {
    return undefined;
  }
};

export const isObject = (value: Json | undefined): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const stringOf = (value: Json | undefined): string | null =>
  typeof value === "string" ? value : null;

export const numberOf = (value: Json | undefined): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

export const arrayOf = (value: Json | undefined): ReadonlyArray<Json> | null =>
  Array.isArray(value) ? value : null;

export const idOf = (value: Json | undefined): RpcId | null =>
  typeof value === "string" || typeof value === "number" ? value : null;
/* oxlint-enable */

/** A JSON-RPC server error, in the range MCP leaves to implementations. */
export const SERVER_ERROR = -32000;

/** Only the Daemon's own listeners: a file can't point a relay anywhere else. */
export const loopbackUrl = (raw: string): string | null => {
  const url = URL.canParse(raw) ? new URL(raw) : null;

  return url !== null && url.protocol === "http:" && url.hostname === "127.0.0.1" ? raw : null;
};

/** Why the Daemon gave no answer, as the agent reads it. */
export const refusal = (status: number) =>
  status === 401
    ? "This session's Polaris tools are no longer available"
    : `The Polaris Daemon answered HTTP ${status}`;

export const UNREACHABLE = "The Polaris Daemon isn't reachable on this host";
