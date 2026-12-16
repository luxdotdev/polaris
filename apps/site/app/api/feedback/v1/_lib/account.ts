import { AccountStatementJwt, StoredFeedbackSenderAccount } from "@polaris/feedback";
import { StatementClaims } from "@polaris/protocol";
import { Schema } from "effect";
import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from "jose";

const issuer = "https://auth.polaris.lux.dev";

const jwks = createRemoteJWKSet(new URL("/api/auth/jwks", issuer), { timeoutDuration: 3000 });

const claims = Schema.decodeUnknownSync(StatementClaims);

export async function verifyStatement(
  statement: string,
  keys: JWTVerifyGetKey = jwks
): Promise<StoredFeedbackSenderAccount | null> {
  if (!Schema.is(AccountStatementJwt)(statement)) return null;

  try {
    const { payload } = await jwtVerify(statement, keys, {
      issuer,
      algorithms: ["EdDSA"],
      maxTokenAge: 900,
      requiredClaims: ["exp", "iat"],
    });

    const value = claims(payload);

    if (
      (value.aud !== undefined && value.aud !== issuer) ||
      value.iat === undefined ||
      value.exp - value.iat > 900 ||
      !/^[\w-]{1,128}$/.test(value.sub) ||
      !/^[\w-]{43}$/.test(value.cnf.noiseKey)
    )
      return null;

    return StoredFeedbackSenderAccount.make({
      kind: "account",
      personId: value.sub,
      login: value.login,
      name: value.name,
      email: value.commitEmail,
    });
  } catch (error) {
    if (
      error instanceof errors.JWKSTimeout ||
      error instanceof errors.JWKSInvalid ||
      error instanceof TypeError ||
      (error instanceof errors.JOSEError && error.code === "ERR_JOSE_GENERIC")
    )
      throw new Error("Account verification unavailable");

    return null;
  }
}
