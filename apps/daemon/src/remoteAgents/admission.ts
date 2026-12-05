/**
 * Admission of a Remote Agent's request (apps/gateway/README.md, "Admission on the Host"): its
 * access token must be an `at+jwt` the pinned issuer signed, for the pinned person and the
 * gateway's resource, unexpired and with scope `agent`. The agent is the token's `azp`.
 */
import {
  REMOTE_AGENT_CLOCK_SKEW_S,
  REMOTE_AGENT_SCOPE,
  REMOTE_AGENT_TOKEN_TYP,
  type RemoteAgentAccount,
  RemoteAgentIdentity,
  type RemoteAgentRefused,
  RemoteAgentTokenClaims,
} from "@polaris/protocol";
import { Option, Predicate, Schema } from "effect";
import {
  type Fetch,
  isIssuerUrl,
  issuerKeyCache,
  partBytes,
  partText,
  signedBy,
} from "../shares/jwks.ts";

export type Refusal = RemoteAgentRefused["reason"];

/** What the route pinned: the only Account and resource a token may speak for. */
export interface Pinned {
  readonly account: Pick<RemoteAgentAccount, "issuer" | "personId">;
  readonly resource: string;
}

/** An unknown `kid` refetches the issuer's JWKS at most this often (the contract's minute). */
export const TOKEN_JWKS_REFETCH_MS = 60_000;

const NAME_MAX = 100;

/** Verified tokens remembered at once; a busy agent holds one, a burst of new ones evicts. */
const VERIFIED_MAX = 256;

const Header = Schema.Struct({
  typ: Schema.String,
  alg: Schema.Literal("EdDSA"),
  kid: Schema.String,
});

const decodeHeader = Schema.decodeUnknownOption(Schema.fromJsonString(Header));

const decodeClaims = Schema.decodeUnknownOption(Schema.fromJsonString(RemoteAgentTokenClaims));

const sha256 = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("base64url");

/** The agent's name for people: `client_name` cut to 100 characters, else `azp`'s host name. */
export const agentName = (claims: Pick<RemoteAgentTokenClaims, "azp" | "client_name">) => {
  const given = claims.client_name?.trim() ?? "";

  if (given.length > 0) return given.slice(0, NAME_MAX);

  return (URL.canParse(claims.azp) ? new URL(claims.azp).hostname : claims.azp).slice(0, NAME_MAX);
};

const audiences = (aud: RemoteAgentTokenClaims["aud"]) => (Predicate.isString(aud) ? [aud] : aud);

/** Steps 4 and 5: the claims against what is pinned now and the clock. */
const claimsRefusal = (claims: RemoteAgentTokenClaims, pinned: Pinned, at: number) => {
  const skew = REMOTE_AGENT_CLOCK_SKEW_S * 1000;

  if (claims.iss !== pinned.account.issuer) return "issuer";

  if (!audiences(claims.aud).includes(pinned.resource)) return "audience";

  if (claims.sub !== pinned.account.personId) return "person";

  if (Math.max(claims.nbf ?? 0, claims.iat ?? 0) * 1000 - skew > at) return "expired";

  if (claims.exp * 1000 + skew <= at) return "expired";

  if (!claims.scope.split(" ").includes(REMOTE_AGENT_SCOPE)) return "scope";

  if (claims.azp.length === 0 || claims.azp.length > 2048) return "malformed";

  return null;
};

export interface TokenAdmission {
  /** The Remote Agent `token` speaks for, or why it is refused. Never rejects. */
  readonly admit: (pinned: Pinned, token: string) => Promise<RemoteAgentIdentity | Refusal>;
  /** Fetches the issuer's JWKS now; false when it can't be had (`issuer-unreachable`). */
  readonly prime: (issuer: string) => Promise<boolean>;
}

export const tokenAdmission = (
  options: { readonly fetch?: Fetch | undefined; readonly now?: (() => number) | undefined } = {}
): TokenAdmission => {
  const now = options.now ?? Date.now;

  const keys = issuerKeyCache({
    fetch: options.fetch,
    now,
    refetchMs: TOKEN_JWKS_REFETCH_MS,
  });

  // A signature checked once holds until `exp`: claims are compared on every request.
  const verified = new Map<string, RemoteAgentTokenClaims>();

  const remember = (hash: string, claims: RemoteAgentTokenClaims) => {
    if (verified.size >= VERIFIED_MAX) verified.delete(verified.keys().next().value ?? "");
    verified.set(hash, claims);
  };

  const signedClaims = async (
    issuer: string,
    token: string
  ): Promise<RemoteAgentTokenClaims | Refusal> => {
    const parts = token.split(".");
    const [head, body, signature] = parts;

    if (parts.length !== 3 || head === undefined || body === undefined || signature === undefined)
      return "malformed";
    const header = Option.getOrNull(decodeHeader(partText(head)));
    const claims = Option.getOrNull(decodeClaims(partText(body)));

    // A registration token (`polaris-registration+jwt`, scope `hosts`, no `azp`) fails here.
    if (header === null || claims === null || header.typ !== REMOTE_AGENT_TOKEN_TYP)
      return "malformed";

    // Keys come only from the pinned issuer, never from a URL the token names.
    if (claims.iss !== issuer) return "issuer";

    if (!isIssuerUrl(issuer)) return "issuer-unreachable";
    let found: ReadonlyArray<{ readonly key: CryptoKey }>;

    try {
      found = await keys.keysFor(issuer, header.kid);
    } catch {
      return "issuer-unreachable";
    }

    const signed = new TextEncoder().encode(`${head}.${body}`);

    return (await signedBy(found, partBytes(signature), signed)) ? claims : "signature";
  };

  const admit = async (pinned: Pinned, token: string): Promise<RemoteAgentIdentity | Refusal> => {
    const hash = sha256(token);
    let claims: RemoteAgentTokenClaims | Refusal | undefined = verified.get(hash);

    if (claims === undefined) {
      claims = await signedClaims(pinned.account.issuer, token);

      if (Predicate.isString(claims)) return claims;
    }

    const at = now();
    const refusal = claimsRefusal(claims, pinned, at);

    if (refusal === "expired") verified.delete(hash);
    else if (refusal === null && !verified.has(hash)) remember(hash, claims);

    if (refusal !== null) return refusal;

    return new RemoteAgentIdentity({ clientId: claims.azp, name: agentName(claims) });
  };

  return {
    admit: (pinned, token) => admit(pinned, token).catch((): Refusal => "malformed"),
    prime: (issuer) =>
      isIssuerUrl(issuer)
        ? keys.prime(issuer).then(
            () => true,
            () => false
          )
        : Promise.resolve(false),
  };
};
