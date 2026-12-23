/**
 * A stand-in Account Server for tests: its JWKS at `/api/auth/jwks`, and access and registration
 * tokens shaped as apps/accounts signs them (EdDSA, `iss` the bare origin).
 */
import {
  GATEWAY_REGISTRATION_SCOPE,
  REMOTE_AGENT_SCOPE,
  REMOTE_AGENT_TOKEN_TYP,
} from "@polaris/protocol";
import { exportJWK, generateKeyPair, type JWTPayload, SignJWT } from "jose";
import { REGISTRATION_TOKEN_TYP } from "../auth/tokens.ts";

export interface AccessOptions {
  readonly sub: string;
  readonly azp?: string;
  readonly scope?: string;
  readonly aud?: string;
  readonly typ?: string;
  readonly expiresInS?: number;
  readonly clientName?: string;
}

export const startFakeIssuer = async () => {
  const { privateKey, publicKey } = await generateKeyPair("EdDSA", { crv: "Ed25519" });
  const kid = crypto.randomUUID();
  const jwk = { ...(await exportJWK(publicKey)), kid, alg: "EdDSA", use: "sig" };
  let jwksFetches = 0;

  const http = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request) => {
      if (new URL(request.url).pathname !== "/api/auth/jwks")
        return new Response("not found", { status: 404 });
      jwksFetches++;

      return Response.json({ keys: [jwk] });
    },
  });

  const origin = `http://127.0.0.1:${http.port}`;

  const sign = (typ: string, claims: JWTPayload, aud: string, expiresInS: number) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: "EdDSA", typ, kid })
      .setIssuer(origin)
      .setAudience(aud)
      .setIssuedAt()
      .setExpirationTime(Math.floor(Date.now() / 1000) + expiresInS)
      .sign(privateKey);

  /** A Remote Agent's access token for `resource`. */
  const access = (resource: string, options: AccessOptions) =>
    sign(
      options.typ ?? REMOTE_AGENT_TOKEN_TYP,
      {
        sub: options.sub,
        azp: options.azp ?? "https://agent.example.dev/oauth/client.json",
        scope: options.scope ?? `${REMOTE_AGENT_SCOPE} offline_access`,
        client_name: options.clientName ?? "Example agent",
      },
      options.aud ?? resource,
      options.expiresInS ?? 900
    );

  /** A registration token for `resource`, as `POST /v1/remote-agents/registration` gives one. */
  const registration = (resource: string, sub: string, typ = REGISTRATION_TOKEN_TYP) =>
    sign(typ, { sub, scope: GATEWAY_REGISTRATION_SCOPE }, resource, 300);

  return {
    origin,
    access,
    registration,
    get jwksFetches() {
      return jwksFetches;
    },
    stop: () => http.stop(true),
  };
};

export type FakeIssuer = Awaited<ReturnType<typeof startFakeIssuer>>;
