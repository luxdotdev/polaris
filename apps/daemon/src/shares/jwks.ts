/**
 * An Account Server's signing keys (apps/accounts/README.md): its JWKS, fetched over TLS from
 * the pinned issuer only and cached. Shares' statements (ADR 0112) and Remote Agents' access
 * tokens (ADR 0124) are both EdDSA JWTs checked against them.
 */
import { STATEMENT_LIFETIME_S } from "@polaris/protocol";
import { Option, Schema } from "effect";
import { fromIssuer, readCapped } from "./body.ts";

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** An issuer the Host asks: an https origin, or http for an Account Server on this machine. */
export const isIssuerUrl = (issuer: string): boolean => {
  if (!URL.canParse(issuer)) return false;
  const url = new URL(issuer);

  if (url.origin !== issuer) return false;

  return url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname));
};

const Jwks = Schema.Struct({
  keys: Schema.Array(
    Schema.Struct({
      kty: Schema.String,
      crv: Schema.optionalKey(Schema.String),
      x: Schema.optionalKey(Schema.String),
      kid: Schema.optionalKey(Schema.String),
    })
  ),
});

const decodeJwks = Schema.decodeUnknownOption(Schema.fromJsonString(Jwks));

/** The most a JWKS answer may weigh and hold; an Account Server keeps a handful of keys. */
export const JWKS_MAX_BYTES = 16 * 1024;

const JWKS_MAX_KEYS = 16;

const KEY_FIELD_MAX = 256;

/** How long an issuer's JWKS is trusted to be complete: an unknown `kid` refetches after it. */
export const JWKS_REFETCH_MS = 30_000;

/** The longest a fetched JWKS is used before it is fetched again: a statement's lifetime. */
export const JWKS_MAX_AGE_MS = STATEMENT_LIFETIME_S * 1000;

/** Past its max age, while the issuer can't be reached, a JWKS is still used this long. */
export const JWKS_OUTAGE_GRACE_MS = 5 * 60_000;

const JWKS_TIMEOUT_MS = 10_000;

interface IssuerKeys {
  readonly keys: ReadonlyArray<{ readonly kid: string | null; readonly key: CryptoKey }>;
  readonly fetchedAt: number;
  /** When the JWKS must be fetched again; its `Cache-Control` max-age, within bounds. */
  readonly staleAt: number;
}

/** The JWKS's max age: `Cache-Control` within [`JWKS_REFETCH_MS`, `JWKS_MAX_AGE_MS`]. */
export const jwksMaxAge = (cacheControl: string | null): number => {
  const directives = (cacheControl ?? "").toLowerCase();

  if (/\b(no-store|no-cache)\b/.test(directives)) return JWKS_REFETCH_MS;
  const maxAge = /\bmax-age=(\d+)/.exec(directives)?.[1];

  if (maxAge === undefined) return JWKS_MAX_AGE_MS;

  return Math.min(Math.max(Number(maxAge) * 1000, JWKS_REFETCH_MS), JWKS_MAX_AGE_MS);
};

/** A JWT part as text. */
export const partText = (part: string) => Buffer.from(part, "base64url").toString("utf8");

/** base64url as bytes over their own ArrayBuffer, which WebCrypto takes. */
export const partBytes = (part: string) => new Uint8Array(Buffer.from(part, "base64url"));

export interface IssuerKeyCache {
  /**
   * The issuer's keys for `kid` (any key when null): refetched past the JWKS's max age, and for
   * an unknown `kid` at most once per `refetchMs`. Rejects when none can be had.
   */
  readonly keysFor: (
    issuer: string,
    kid: string | null
  ) => Promise<ReadonlyArray<{ readonly key: CryptoKey }>>;
  /** Fetches the issuer's JWKS now; rejects when it can't. */
  readonly prime: (issuer: string) => Promise<void>;
}

export const issuerKeyCache = (
  options: {
    readonly fetch?: Fetch | undefined;
    readonly now?: (() => number) | undefined;
    /** The least time between refetches for an unknown `kid`; `JWKS_REFETCH_MS` unless given. */
    readonly refetchMs?: number | undefined;
  } = {}
): IssuerKeyCache => {
  const request = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const refetchMs = options.refetchMs ?? JWKS_REFETCH_MS;
  const cache = new Map<string, IssuerKeys>();
  const loading = new Map<string, Promise<IssuerKeys>>();
  /** When each issuer's last refetch failed; another waits `refetchMs`. */
  const failedAt = new Map<string, number>();

  const load = async (issuer: string): Promise<IssuerKeys> => {
    const response = await request(`${issuer}/api/auth/jwks`, {
      redirect: "error",
      signal: AbortSignal.timeout(JWKS_TIMEOUT_MS),
    });

    if (!fromIssuer(response, issuer)) throw new Error("the JWKS came from another origin");

    if (!response.ok) throw new Error(`the JWKS answered ${response.status}`);
    const body = await readCapped(response, JWKS_MAX_BYTES);

    if (body === null) throw new Error("the JWKS is too large");
    const jwks = Option.getOrThrow(decodeJwks(body));

    if (jwks.keys.length > JWKS_MAX_KEYS) throw new Error("the JWKS holds too many keys");

    const keys = await Promise.all(
      jwks.keys
        .filter((jwk) => jwk.kty === "OKP" && jwk.crv === "Ed25519" && jwk.x !== undefined)
        .filter((jwk) => Math.max(jwk.x?.length ?? 0, jwk.kid?.length ?? 0) <= KEY_FIELD_MAX)
        .map(async (jwk) => ({
          kid: jwk.kid ?? null,
          key: await crypto.subtle.importKey(
            "raw",
            partBytes(jwk.x ?? ""),
            { name: "Ed25519" },
            false,
            ["verify"]
          ),
        }))
    );

    const fetchedAt = now();

    const loaded = {
      keys,
      fetchedAt,
      staleAt: fetchedAt + jwksMaxAge(response.headers.get("cache-control")),
    };

    cache.set(issuer, loaded);
    failedAt.delete(issuer);

    return loaded;
  };

  /** One fetch per issuer at a time, however many JWTs wait on it. */
  const fresh = (issuer: string) => {
    const pending = loading.get(issuer) ?? load(issuer).finally(() => loading.delete(issuer));
    loading.set(issuer, pending);

    return pending;
  };

  const candidates = (keys: IssuerKeys, kid: string | null) =>
    keys.keys.filter((entry) => kid === null || entry.kid === kid);

  /** A stale JWKS, while the issuer is unreachable: used within the grace, refused past it. */
  const stale = (issuer: string, kid: string | null) => {
    const cached = cache.get(issuer);

    if (cached === undefined || now() >= cached.staleAt + JWKS_OUTAGE_GRACE_MS)
      throw new Error("the issuer's JWKS can't be fetched");

    return candidates(cached, kid);
  };

  const refetch = async (issuer: string, kid: string | null) => {
    const failed = failedAt.get(issuer);

    if (failed !== undefined && cache.has(issuer) && now() - failed < refetchMs)
      return stale(issuer, kid);

    try {
      return candidates(await fresh(issuer), kid);
    } catch {
      failedAt.set(issuer, now());

      return stale(issuer, kid);
    }
  };

  const keysFor = async (issuer: string, kid: string | null) => {
    const cached = cache.get(issuer);
    const at = now();

    if (cached !== undefined && at < cached.staleAt) {
      const known = candidates(cached, kid);

      if (known.length > 0 || at - cached.fetchedAt < refetchMs) return known;
    }

    return refetch(issuer, kid);
  };

  return { keysFor, prime: async (issuer) => void (await fresh(issuer)) };
};

/** Whether one of `keys` signed `signed`. */
export const signedBy = async (
  keys: ReadonlyArray<{ readonly key: CryptoKey }>,
  signature: Uint8Array<ArrayBuffer>,
  signed: Uint8Array<ArrayBuffer>
) => {
  for (const { key } of keys)
    if (await crypto.subtle.verify({ name: "Ed25519" }, key, signature, signed)) return true;

  return false;
};
