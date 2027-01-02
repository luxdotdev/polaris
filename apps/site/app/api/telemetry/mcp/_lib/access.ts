/** Who may call the Telemetry MCP (README: Endpoint): the token's checks, then the allowlist. */
import { RemoteAgentTokenClaims, TELEMETRY_SCOPE } from "@polaris/protocol";
import { Option, Schema } from "effect";
import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from "jose";
import { gateConfigured, parseAllowlist } from "../../../../../lib/telemetry/adminSession";
import { issuer, SITE_ORIGIN, DEV_ORIGIN } from "../../../../../lib/telemetry/adminSignIn";
import { isProduction, type AdminEnv } from "../../../../../lib/telemetry/adminStore";

export const MCP_PATH = "/api/telemetry/mcp";

const METADATA_PATH = `/.well-known/oauth-protected-resource${MCP_PATH}`;

const ACCESS_TOKEN_TYP = "at+jwt";

const CLOCK_SKEW_S = 30;

const headers = { "cache-control": "private, no-store" };

const origin = (env: AdminEnv) => (isProduction(env) ? SITE_ORIGIN : DEV_ORIGIN);

export const resourceOf = (env: AdminEnv) => `${origin(env)}${MCP_PATH}`;

const notFound = () => new Response(null, { status: 404, headers });

/** RFC 9728 metadata; 404 while the dashboards themselves are off. */
export const protectedResource = (env: AdminEnv): Response =>
  gateConfigured(env)
    ? Response.json(
        {
          resource: resourceOf(env),
          authorization_servers: [issuer(env)],
          scopes_supported: [TELEMETRY_SCOPE],
          bearer_methods_supported: ["header"],
          resource_name: "Polaris Product Telemetry",
        },
        { headers }
      )
    : notFound();

/** `offline_access` is asked for so an SDK client gets a refresh token, as on the Gateway. */
const challenge = (env: AdminEnv, status: 401 | 403, error?: string) => {
  const parts = [
    ...(error === undefined ? [] : [`error="${error}"`]),
    `scope="${TELEMETRY_SCOPE} offline_access"`,
    `resource_metadata="${origin(env)}${METADATA_PATH}"`,
  ];

  return new Response(null, {
    status,
    headers: { ...headers, "www-authenticate": `Bearer ${parts.join(", ")}` },
  });
};

const keySets = new Map<string, JWTVerifyGetKey>();

const keysOf = (base: string): JWTVerifyGetKey => {
  const known = keySets.get(base);

  if (known !== undefined) return known;

  const keys = createRemoteJWKSet(new URL(`${base}/api/auth/jwks`), {
    cooldownDuration: 60_000,
    timeoutDuration: 5_000,
  });

  keySets.set(base, keys);

  return keys;
};

const bearer = (request: Request) =>
  /^Bearer[ \t]+([A-Za-z0-9._~+/=-]+)$/i.exec(
    request.headers.get("authorization")?.trim() ?? ""
  )?.[1];

const decodeClaims = Schema.decodeUnknownOption(RemoteAgentTokenClaims);

const isJoseError = Schema.is(Schema.instanceOf(errors.JOSEError));

const isKeysTimeout = Schema.is(Schema.instanceOf(errors.JWKSTimeout));

export type Access =
  | { readonly ok: true; readonly personId: string }
  | { readonly ok: false; readonly response: Response };

const refuse = (response: Response): Access => ({ ok: false, response });

/** An allowlisted admin's ID, or the response that refuses the request. */
export async function authorize(
  request: Request,
  env: AdminEnv,
  keys?: JWTVerifyGetKey
): Promise<Access> {
  if (!gateConfigured(env)) return refuse(notFound());

  const token = bearer(request);

  if (token === undefined) return refuse(challenge(env, 401));

  let payload: unknown;

  try {
    ({ payload } = await jwtVerify(token, keys ?? keysOf(issuer(env)), {
      issuer: issuer(env),
      audience: resourceOf(env),
      typ: ACCESS_TOKEN_TYP,
      algorithms: ["EdDSA"],
      clockTolerance: CLOCK_SKEW_S,
      requiredClaims: ["exp", "sub"],
    }));
  } catch (error) {
    return refuse(
      isJoseError(error) && !isKeysTimeout(error)
        ? challenge(env, 401, "invalid_token")
        : new Response("The Account Server's keys could not be fetched.", {
            status: 503,
            headers: { ...headers, "retry-after": "60" },
          })
    );
  }

  const claims = Option.getOrUndefined(decodeClaims(payload));

  if (claims === undefined) return refuse(challenge(env, 401, "invalid_token"));

  if (!claims.scope.split(" ").includes(TELEMETRY_SCOPE))
    return refuse(challenge(env, 403, "insufficient_scope"));

  // No challenge: signing in again as the same person would change nothing.
  if (!parseAllowlist(env).has(claims.sub))
    return refuse(
      new Response("This account isn't a Product Telemetry admin.", { status: 403, headers })
    );

  return { ok: true, personId: claims.sub };
}
