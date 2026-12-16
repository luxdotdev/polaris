import { createHash } from "node:crypto";
import { Schema } from "effect";
import { type NextRequest, NextResponse } from "next/server";
import * as oidc from "openid-client";
import { requestAccount, type Settings } from "./config.ts";

const clientId = "polaris-web-app";

const acr = "urn:polaris:acr:passkey";

const maxAge = 300;

const lifetime = 30 * 24 * 3600;

const callbackPath = "/api/auth/callback";

const transaction = "__Host-polaris-login";

const refresh = "__Host-polaris-refresh";

const idToken = "__Host-polaris-id";

export const access = "__Host-polaris-access";

export const handleCookie = "__Host-polaris-handle";

export const account = "__Host-polaris-account";

export const ceremony = "__Host-polaris-ceremony";

const cookie = { path: "/", secure: true, httpOnly: true, sameSite: "strict" } as const;

const discover = async (config: Settings) => {
  if (!config.secret) throw new Error("WEB_APP_CLIENT_SECRET is required");

  const client = await oidc.discovery(
    new URL(config.issuer),
    clientId,
    { id_token_signed_response_alg: "EdDSA" },
    oidc.ClientSecretBasic(config.secret),
    {
      [oidc.customFetch]: (url, { method, headers, body, signal }) =>
        requestAccount(config, url, {
          method,
          headers,
          body: body instanceof Uint8Array ? Uint8Array.from(body) : (body ?? null),
          signal: signal ?? null,
        }),
      execute: [oidc.enableNonRepudiationChecks],
      timeout: 10,
    }
  );

  const metadata = client.serverMetadata();

  if (
    !metadata.authorization_endpoint ||
    new URL(metadata.authorization_endpoint).origin !== config.issuer
  )
    throw new Error("Unexpected authorization endpoint");

  return client;
};

const decodeLogin = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      state: Schema.NonEmptyString,
      nonce: Schema.NonEmptyString,
      verifier: Schema.NonEmptyString,
    })
  )
);

export const login = async (config: Settings) => {
  const client = await discover(config);
  const verifier = oidc.randomPKCECodeVerifier();
  const state = oidc.randomState();
  const nonce = oidc.randomNonce();

  const url = oidc.buildAuthorizationUrl(client, {
    response_type: "code",
    redirect_uri: config.app + callbackPath,
    scope: "openid profile offline_access web-app",
    resource: config.issuer,
    acr_values: acr,
    max_age: String(maxAge),
    state,
    nonce,
    code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
    code_challenge_method: "S256",
  });

  const response = NextResponse.redirect(url, 303);
  // Only this short-lived cookie must survive a cross-site top-level callback.
  response.cookies.set(transaction, JSON.stringify({ state, nonce, verifier }), {
    ...cookie,
    sameSite: "lax",
    maxAge: 600,
  });

  return response;
};

const setTokens = (response: NextResponse, tokens: oidc.TokenEndpointResponse) => {
  if (!tokens.refresh_token || tokens.token_type.toLowerCase() !== "bearer")
    throw new Error("Expected a rotating refresh token and bearer access token");

  if (tokens.id_token)
    response.cookies.set(idToken, tokens.id_token, { ...cookie, maxAge: lifetime });
  response.cookies.set(refresh, tokens.refresh_token, { ...cookie, maxAge: lifetime });
  response.cookies.set(access, tokens.access_token, {
    ...cookie,
    maxAge: Math.max(0, Math.min(tokens.expires_in ?? 900, 900) - 30),
  });
};

export const clear = (response: NextResponse, name: string) => {
  response.cookies.set(name, "", { ...cookie, maxAge: 0 });
};

export const callback = async (config: Settings, request: NextRequest) => {
  try {
    const { state, nonce, verifier } = decodeLogin(request.cookies.get(transaction)?.value);
    const url = new URL(config.app + callbackPath);
    url.search = request.nextUrl.search;

    const tokens = await oidc.authorizationCodeGrant(
      await discover(config),
      url,
      {
        expectedState: state,
        expectedNonce: nonce,
        pkceCodeVerifier: verifier,
        maxAge,
        idTokenExpected: true,
      },
      { resource: config.issuer }
    );

    const claims = tokens.claims();

    if (
      !tokens.id_token ||
      !Array.isArray(claims?.amr) ||
      !claims.amr.includes("passkey") ||
      !Schema.is(Schema.NonEmptyString)(claims.preferred_username) ||
      !Schema.is(Schema.NonEmptyString)(claims.sid) ||
      claims.acr !== acr ||
      !claims.auth_time ||
      claims.auth_time > Date.now() / 1000 + 30
    )
      throw new Error("Expected a recent passkey ceremony");
    const response = NextResponse.redirect(config.app, 303);
    setTokens(response, tokens);

    const key = createHash("sha256")
      .update(JSON.stringify([claims.iss, claims.sub, claims.sid]))
      .digest("base64url");

    response.cookies.set(handleCookie, claims.preferred_username, { ...cookie, maxAge: lifetime });
    response.cookies.set(account, key, { ...cookie, maxAge: lifetime });
    response.cookies.set(ceremony, "1", { ...cookie, maxAge });
    clear(response, transaction);

    return response;
  } catch {
    const response = NextResponse.redirect(`${config.app}/?signin=failed`, 303);
    clear(response, transaction);

    return response;
  }
};

export const accessToken = async (config: Settings, request: NextRequest) => {
  const token = request.cookies.get(refresh)?.value;

  if (!token) return null;
  const cached = request.cookies.get(access)?.value;

  if (cached) return { bearer: cached, commit: () => {} };

  try {
    const tokens = await oidc.refreshTokenGrant(await discover(config), token, {
      resource: config.issuer,
    });

    return {
      bearer: tokens.access_token,
      commit: (response: NextResponse) => setTokens(response, tokens),
    };
  } catch (error) {
    if (error instanceof oidc.ResponseBodyError && error.error === "invalid_grant") return null;
    throw error;
  }
};

export const logout = async (config: Settings, request: NextRequest) => {
  const hint = request.cookies.get(idToken)?.value;
  let status = 204;

  try {
    if (hint) {
      const client = await discover(config);
      const endpoint = client.serverMetadata().end_session_endpoint;

      if (!endpoint) throw new Error("Missing sign-out endpoint");

      const result = await requestAccount(config, endpoint, {
        method: "POST",
        body: new URLSearchParams({ id_token_hint: hint }),
      });

      if (!result.ok) status = 502;
    }
  } catch {
    status = 502;
  }

  const response = new NextResponse(null, { status });

  for (const name of [transaction, refresh, access, account, handleCookie, ceremony, idToken])
    clear(response, name);

  return response;
};
