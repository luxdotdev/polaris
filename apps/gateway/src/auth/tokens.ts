/**
 * Checks the two bearer tokens the gateway takes (README: The MCP endpoint, The Host registry
 * API): a Remote Agent's access token on `/mcp`, a registration token on `/v1/hosts`. Each is
 * refused where the other belongs. The gateway keeps neither.
 */
import {
  GatewayRegistrationClaims,
  GATEWAY_REGISTRATION_SCOPE,
  type PersonId,
  REMOTE_AGENT_CLOCK_SKEW_S,
  REMOTE_AGENT_SCOPE,
  REMOTE_AGENT_TOKEN_TYP,
  RemoteAgentTokenClaims,
} from "@polaris/protocol";
import { Option, Schema } from "effect";
import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from "jose";

/** The `typ` of a registration token (apps/accounts/README.md). */
export const REGISTRATION_TOKEN_TYP = "polaris-registration+jwt";

/** At most one JWKS refetch a minute, on an unknown `kid`. */
const JWKS_COOLDOWN_MS = 60_000;

const JWKS_TIMEOUT_MS = 5_000;

export interface Agent {
  readonly personId: PersonId;
  /** The token's `azp`: the agent's Client ID Metadata Document URL. */
  readonly clientId: string;
}

/**
 * `missing`: no bearer token. `invalid`: a token that fails any check but scope.
 * `scope`: a valid token without the scope this endpoint needs. `unavailable`: the issuer's
 * keys could not be fetched, so nothing could be checked.
 */
export type TokenCheck<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly reason: "missing" | "invalid" | "scope" | "unavailable" };

const refused = (reason: "missing" | "invalid" | "scope" | "unavailable") =>
  ({ ok: false, reason }) as const;

/** The bearer token of an `Authorization` header, or null. */
export const bearerOf = (request: Request): string | null => {
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer[ \t]+([A-Za-z0-9._~+/=-]+)$/i.exec(header.trim());

  return match?.[1] ?? null;
};

const decodeAccess = Schema.decodeUnknownOption(RemoteAgentTokenClaims);

const decodeRegistration = Schema.decodeUnknownOption(GatewayRegistrationClaims);

const scopes = (scope: string) => new Set(scope.split(" ").filter((s) => s.length > 0));

export interface TokenVerifierOptions {
  readonly issuer: string;
  readonly resource: string;
  /** For tests: keys from elsewhere than `{issuer}/api/auth/jwks`. */
  readonly keys?: JWTVerifyGetKey;
}

const isJoseError = Schema.is(Schema.instanceOf(errors.JOSEError));

const isKeysTimeout = Schema.is(Schema.instanceOf(errors.JWKSTimeout));

/**
 * Runs a check; a failure fetching keys (network, timeout) is `unavailable`, and every other
 * failure is the token's.
 */
const checked = async <A>(run: () => Promise<TokenCheck<A>>): Promise<TokenCheck<A>> => {
  try {
    return await run();
  } catch (error) {
    return isKeysTimeout(error) || !isJoseError(error)
      ? refused("unavailable")
      : refused("invalid");
  }
};

export const tokenVerifier = (options: TokenVerifierOptions) => {
  const keys =
    options.keys ??
    createRemoteJWKSet(new URL(`${options.issuer}/api/auth/jwks`), {
      cooldownDuration: JWKS_COOLDOWN_MS,
      timeoutDuration: JWKS_TIMEOUT_MS,
    });

  const verify = async (token: string, typ: string) => {
    const { payload } = await jwtVerify(token, keys, {
      issuer: options.issuer,
      audience: options.resource,
      typ,
      algorithms: ["EdDSA"],
      clockTolerance: REMOTE_AGENT_CLOCK_SKEW_S,
      requiredClaims: ["exp", "sub"],
    });

    return payload;
  };

  /** A Remote Agent's access token: `at+jwt`, this gateway's `aud`, scope `agent`, an `azp`. */
  const access = async (token: string | null): Promise<TokenCheck<Agent>> => {
    if (token === null) return refused("missing");

    return checked(async () => {
      const claims = Option.getOrNull(decodeAccess(await verify(token, REMOTE_AGENT_TOKEN_TYP)));

      if (claims === null || claims.azp.length === 0) return refused("invalid");

      if (!scopes(claims.scope).has(REMOTE_AGENT_SCOPE)) return refused("scope");

      return { ok: true, value: { personId: claims.sub, clientId: claims.azp } };
    });
  };

  /** A registration token: `polaris-registration+jwt`, this gateway's `aud`, scope exactly `hosts`. */
  const registration = async (token: string | null): Promise<TokenCheck<PersonId>> => {
    if (token === null) return refused("missing");

    return checked(async () => {
      const claims = Option.getOrNull(
        decodeRegistration(await verify(token, REGISTRATION_TOKEN_TYP))
      );

      if (claims === null || claims.scope !== GATEWAY_REGISTRATION_SCOPE) return refused("invalid");

      return { ok: true, value: claims.sub };
    });
  };

  return { access, registration };
};

export type TokenVerifier = ReturnType<typeof tokenVerifier>;
