import type { BetterAuthPlugin } from "better-auth";
import { createAuthEndpoint } from "better-auth/api";
import { type JwtOptions, signJWT } from "better-auth/plugins/jwt";
import { Schema } from "effect";
import { createLocalJWKSet, errors, jwtVerify } from "jose";
import type { Auth } from "../auth/index.ts";

export const CLIENT_ID = "polaris-web-app";

export const PASSKEY_ACR = "urn:polaris:acr:passkey";

export const ID_TYPE = "JWT";

export const ACCESS_TYPE = "at+jwt";

const SigningRequest = Schema.Struct({
  typ: Schema.String,
  payload: Schema.Record(Schema.String, Schema.Unknown),
});

/** Only server code sets the protected type; a statement, an ID token and an access token never substitute for one another. */
export const webSigning = (options: JwtOptions) =>
  ({
    id: "polaris-web-signing",
    endpoints: {
      signWebToken: createAuthEndpoint.serverOnly(
        { method: "POST", body: Schema.toStandardSchemaV1(SigningRequest) },
        async (ctx) => {
          const token = await signJWT(ctx, {
            options,
            header: { typ: ctx.body.typ },
            payload: ctx.body.payload,
          });

          return ctx.json({ token });
        }
      ),
    },
  }) satisfies BetterAuthPlugin;

export const sign = async (
  auth: Auth,
  typ: string,
  payload: (typeof SigningRequest.Type)["payload"]
) => (await auth.api.signWebToken({ body: { typ, payload } })).token;

export const verify = async (
  auth: Auth,
  issuer: string,
  token: string,
  typ: typeof ACCESS_TYPE | typeof ID_TYPE
) => {
  const keys = createLocalJWKSet(await auth.api.getJwks());
  const audience = typ === ID_TYPE ? CLIENT_ID : issuer;

  const verified = await jwtVerify(token, keys, {
    issuer,
    audience,
    typ,
    algorithms: ["EdDSA"],
    requiredClaims: ["sub", "iat", "exp", "sid"],
  }).catch((cause: unknown) => {
    // Only logout consumes an ID token. Its signature, type, issuer and client still have to verify.
    if (typ === ID_TYPE && cause instanceof errors.JWTExpired) return { payload: cause.payload };

    return undefined;
  });

  return verified?.payload.aud === audience ? verified.payload : undefined;
};
