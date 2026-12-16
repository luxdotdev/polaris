import { eq } from "drizzle-orm";
import { session, webPasskey } from "../db/schema.ts";
import { type Accounts, randomNoiseKey } from "../testing/harness.ts";
import { seconds } from "./context.ts";
import { sign, ACCESS_TYPE, CLIENT_ID } from "./tokens.ts";

/** A signed grant for a real sign-in, for tests below the OIDC/WebAuthn boundary. */
export const testGrant = async (
  accounts: Accounts,
  token: string,
  options: { authTime?: number; passkey?: boolean } = {}
) => {
  const [current] = await accounts.db.select().from(session).where(eq(session.token, token));

  if (!current) throw new Error("Missing test session");
  const { id: sessionId, userId } = current;
  const passkeyId = crypto.randomUUID();
  const passkey = options.passkey !== false;

  if (passkey)
    await accounts.db.insert(webPasskey).values({
      id: passkeyId,
      name: "Test passkey",
      userId,
      credentialId: randomNoiseKey(),
      publicKey: randomNoiseKey(),
      counter: 0,
    });

  const access = await sign(accounts.auth, ACCESS_TYPE, {
    sub: userId,
    sid: sessionId,
    azp: CLIENT_ID,
    iat: seconds(),
    scope: "openid profile web-app",
    auth_time: options.authTime ?? seconds(),
    amr: passkey ? ["passkey"] : [],
    passkey_id: passkey ? passkeyId : undefined,
  });

  return { userId, sessionId, token: access, passkeyId };
};
