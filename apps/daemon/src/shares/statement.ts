/**
 * Statements (ADR 0112; apps/accounts/README.md is the contract): an EdDSA JWT an Account
 * Server signs, binding a person to one device's relay Noise key. The Host checks it against
 * the JWKS of the issuer pinned on the Share, fetched over TLS from that issuer and cached.
 */
import {
  type PersonId,
  STATEMENT_LIFETIME_S,
  StatementClaims,
  StatementRejected,
} from "@polaris/protocol";
import { Effect, Option, Predicate, Schema } from "effect";
import {
  type Fetch,
  isIssuerUrl,
  issuerKeyCache,
  partBytes as bytes,
  partText as text,
  signedBy,
} from "./jwks.ts";

export {
  type Fetch,
  isIssuerUrl,
  JWKS_MAX_AGE_MS,
  JWKS_MAX_BYTES,
  JWKS_OUTAGE_GRACE_MS,
  JWKS_REFETCH_MS,
  jwksMaxAge,
} from "./jwks.ts";

const Header = Schema.Struct({
  alg: Schema.Literal("EdDSA"),
  kid: Schema.optionalKey(Schema.String),
});

const decodeHeader = Schema.decodeUnknownOption(Schema.fromJsonString(Header));

const decodeClaims = Schema.decodeUnknownOption(Schema.fromJsonString(StatementClaims));

/** How far the issuer's clock and the Host's may differ, for `nbf`, `iat` and `exp` alike. */
export const CLOCK_SKEW_MS = 30_000;

/** A statement the pinned issuer signed and that has not expired. */
export interface VerifiedStatement {
  readonly issuer: string;
  readonly personId: PersonId;
  /** base64url of the device's X25519 static public key. */
  readonly noiseKey: string;
  /** Milliseconds since the epoch; never more than a statement's lifetime ahead. */
  readonly expiresAt: number;
  readonly login: string;
  readonly name: string;
  readonly avatarUrl: string | null;
  readonly commitEmail: string | null;
}

type Reason = StatementRejected["reason"];

export interface StatementVerifier {
  /** As `verify`, for code outside Effect: the statement, or why it is refused. Never rejects. */
  readonly check: (
    issuer: string,
    jwt: string
  ) => Promise<VerifiedStatement | StatementRejected["reason"]>;
  /** Fails unless the issuer at `issuer` signed `jwt` and it is still valid. */
  readonly verify: (
    issuer: string,
    jwt: string
  ) => Effect.Effect<VerifiedStatement, StatementRejected>;
}

export const statementVerifier = (
  options: {
    readonly fetch?: Fetch | undefined;
    readonly now?: (() => number) | undefined;
    /** For tests: the clock-skew allowance, `CLOCK_SKEW_MS` unless given. */
    readonly skewMs?: number | undefined;
  } = {}
): StatementVerifier => {
  const skew = options.skewMs ?? CLOCK_SKEW_MS;
  const now = options.now ?? Date.now;
  const { keysFor } = issuerKeyCache({ fetch: options.fetch, now: options.now });

  const check = async (issuer: string, jwt: string): Promise<VerifiedStatement | Reason> => {
    const parts = jwt.split(".");
    const [head, body, signature] = parts;

    if (parts.length !== 3 || head === undefined || body === undefined || signature === undefined)
      return "malformed";
    const header = Option.getOrNull(decodeHeader(text(head)));
    const claims = Option.getOrNull(decodeClaims(text(body)));

    if (header === null || claims === null) return "malformed";

    // Keys are fetched over TLS, and only from the issuer pinned on the Share.
    if (!isIssuerUrl(issuer)) return "issuer-unreachable";

    if (claims.iss !== issuer) return "signature";

    if (claims.aud !== undefined && claims.aud !== issuer) return "signature";
    let keys: Awaited<ReturnType<typeof keysFor>>;

    try {
      keys = await keysFor(issuer, header.kid ?? null);
    } catch {
      return "issuer-unreachable";
    }

    const signed = new TextEncoder().encode(`${head}.${body}`);

    if (!(await signedBy(keys, bytes(signature), signed))) return "signature";
    const at = now();

    // Not valid yet (`nbf`, or an `iat` ahead of the Host) reads as not valid now, like `exp`.
    if (Math.max(claims.nbf ?? 0, claims.iat ?? 0) * 1000 - skew > at) return "expired";

    if (claims.exp * 1000 + skew <= at) return "expired";

    return {
      issuer,
      personId: claims.sub,
      noiseKey: claims.cnf.noiseKey,
      expiresAt: Math.min(claims.exp * 1000 + skew, at + STATEMENT_LIFETIME_S * 1000),
      login: claims.login,
      name: claims.name,
      avatarUrl: claims.avatarUrl,
      commitEmail: claims.commitEmail,
    };
  };

  const settled = (issuer: string, jwt: string) =>
    check(issuer, jwt).catch((): Reason => "malformed");

  return {
    check: settled,
    verify: (issuer, jwt) =>
      Effect.promise(() => settled(issuer, jwt)).pipe(
        Effect.flatMap((result) =>
          Predicate.isString(result)
            ? Effect.fail(new StatementRejected({ reason: result }))
            : Effect.succeed(result)
        )
      ),
  };
};
