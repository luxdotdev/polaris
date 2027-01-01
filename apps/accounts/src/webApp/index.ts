import { REMOTE_AGENT_SCOPE, TELEMETRY_SCOPE } from "@polaris/protocol";
import { Option, Schema } from "effect";
import type { Auth } from "../auth/index.ts";
import { type AccountsConfig, issuesMcpTokens } from "../config.ts";
import type { Database } from "../db/index.ts";
import type { PollTiming } from "../server/pollClock.ts";
import { account, endSignIns } from "./account.ts";
import { authorize, scopes } from "./authorize.ts";
import { browsers } from "./browsers.ts";
import { oauthError, type WebContext } from "./context.ts";
import { isBasic, tokenEndpoint, userInfo } from "./exchange.ts";
import { hosts } from "./hosts.ts";
import { passkeys } from "./passkeys.ts";
import { CLIENT_ID, ID_TYPE, PASSKEY_ACR, verify } from "./tokens.ts";

const base = "/api/auth/oauth2";

const discovery = "/.well-known/openid-configuration";

const metadata = "/.well-known/oauth-authorization-server";

const configuration = ({ config }: WebContext) => {
  const issuer = config.origin;
  const oauth = issuer + base;
  const remote = issuesMcpTokens(config);

  return Response.json({
    issuer,
    authorization_endpoint: `${oauth}/authorize`,
    token_endpoint: `${oauth}/token`,
    revocation_endpoint: `${oauth}/revoke`,
    jwks_uri: `${issuer}/api/auth/jwks`,
    userinfo_endpoint: `${oauth}/userinfo`,
    end_session_endpoint: `${oauth}/end-session`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: remote
      ? ["client_secret_basic", "none"]
      : ["client_secret_basic"],
    id_token_signing_alg_values_supported: ["EdDSA"],
    subject_types_supported: ["public"],
    acr_values_supported: [PASSKEY_ACR],
    scopes_supported: [
      ...scopes,
      ...(config.mcpResources.length > 0 ? [REMOTE_AGENT_SCOPE] : []),
      ...(config.telemetryMcpResource === undefined ? [] : [TELEMETRY_SCOPE]),
    ],
    claims_supported: [
      "sub",
      "name",
      "preferred_username",
      "picture",
      "auth_time",
      "amr",
      "acr",
      "sid",
    ],
    client_id_metadata_document_supported: remote || undefined,
  });
};

const readHint = Schema.decodeUnknownOption(
  Schema.Struct({ sid: Schema.String, sub: Schema.String })
);

const logout = async (ctx: WebContext, req: Request, url: URL) => {
  const params = req.method === "POST" ? new URLSearchParams(await req.text()) : url.searchParams;
  const hint = params.get("id_token_hint");

  if (!hint) return oauthError("invalid_request");
  const session = readHint(await verify(ctx.auth, ctx.config.origin, hint, ID_TYPE));

  if (Option.isNone(session)) return oauthError("invalid_request");

  return endSignIns(ctx, session.value.sub, { kind: "one", sessionId: session.value.sid });
};

/** Remote Agents keep their own provider and resource policy. Never offer their public clients a Web App grant. */
const oidc = async (ctx: WebContext, req: Request, url: URL) => {
  const path = url.pathname;
  const remote = issuesMcpTokens(ctx.config);

  if (
    req.method === "GET" &&
    (path === discovery || (!remote && (path === metadata || path === `${metadata}/api/auth`)))
  )
    return configuration(ctx);

  if (
    path === `${base}/authorize` &&
    req.method === "GET" &&
    (!remote || url.searchParams.get("client_id") === CLIENT_ID)
  )
    return authorize(ctx, req, url);

  if (path === `${base}/userinfo` && ["GET", "POST"].includes(req.method))
    return userInfo(ctx, req);

  if (path === `${base}/end-session` && ["GET", "POST"].includes(req.method))
    return logout(ctx, req, url);

  if (
    req.method === "POST" &&
    (path === `${base}/token` || path === `${base}/revoke`) &&
    (!remote || isBasic(req))
  )
    return tokenEndpoint(ctx, req, path.endsWith("/revoke"));

  return undefined;
};

const dispatch = async (ctx: WebContext, req: Request, url: URL) => {
  const path = url.pathname;

  if (path.startsWith("/v1/hosts")) return hosts(ctx, req);

  if (path.startsWith("/v1/web-app/")) return browsers(ctx, req);

  if (path.startsWith("/v1/account/passkeys/")) return passkeys(ctx, req);

  if (/^\/(?:v1\/)?account(?:\/|$)/.test(path)) return account(ctx, req, path);

  return oidc(ctx, req, url);
};

export const webAppRoutes = (
  config: AccountsConfig,
  auth: Auth,
  db: Database,
  events: EventTarget,
  pollTiming: PollTiming
) => {
  const { webApp } = config;

  const ctx = webApp
    ? {
        config: { ...config, webApp },
        auth,
        db,
        events,
        pollTiming,
        changed: (id: string) => {
          events.dispatchEvent(new Event(id));
        },
      }
    : undefined;

  return async (request: Request) => {
    const url = new URL(request.url);

    if (!ctx) {
      if (/^\/(?:v1\/)?account(?:\/|$)/.test(url.pathname) || url.pathname === discovery)
        return new Response("Not Found", { status: 404 });

      return undefined;
    }

    const response = await dispatch(ctx, request, url);

    if (response) response.headers.set("cache-control", "no-store");

    return response;
  };
};
