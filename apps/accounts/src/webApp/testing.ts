import { expect } from "bun:test";
import type { PublicKeyCredentialJSON } from "@simplewebauthn/server";
import { Schema } from "effect";
import { eq } from "drizzle-orm";
import { session, webPasskey } from "../db/schema.ts";
import { type Accounts, randomNoiseKey, readJson } from "../testing/harness.ts";
import { seconds } from "./context.ts";
import { fakeAuthenticator } from "./fakeAuthenticator.ts";
import { sign, ACCESS_TYPE, CLIENT_ID } from "./tokens.ts";

/** A signed grant for a real sign-in, for tests below the OIDC/WebAuthn boundary. */
export const testGrant = async (
  accounts: Accounts,
  token: string,
  options: { authTime?: number; passkey?: boolean; passkeyId?: string } = {}
) => {
  const [current] = await accounts.db.select().from(session).where(eq(session.token, token));

  if (!current) throw new Error("Missing test session");
  const { id: sessionId, userId } = current;
  const passkeyId = options.passkeyId ?? crypto.randomUUID();
  const passkey = options.passkey !== false;

  if (passkey && !options.passkeyId)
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

const path = "/v1/account/passkeys";

const Challenge = Schema.Struct({ challenge: Schema.String });

const Added = Schema.Struct({ passkeyId: Schema.String });

interface ChallengeRequest {
  readonly continue?: string;
  readonly removePasskey?: string;
  readonly removeHost?: string;
  readonly bindHost?: string;
}

type PasskeyRequest =
  | ChallengeRequest
  | { readonly challenge: string }
  | { readonly response: PublicKeyCredentialJSON; readonly name?: string };

export const passkeyBrowser = async (accounts: Accounts, id: number) => {
  const login = `person-${id}`;
  const { jar, token } = await accounts.signIn({ id, login, name: login, emails: [] });
  const headers = { cookie: jar.header(), origin: accounts.origin };
  const signedIn = await accounts.auth.api.getSession({ headers: new Headers(headers) });

  if (!signedIn) throw new Error("Expected a signed-in browser");
  const userId = signedIn.user.id;

  const post = (action: string, body?: PasskeyRequest) =>
    accounts.call("POST", `${path}/${action}`, { headers, ...(body && { body }) });

  const remove = (passkeyId: string) =>
    accounts.call("DELETE", `${path}/${passkeyId}`, { headers });

  const challenge = async (action: "register" | "assert", body?: ChallengeRequest) => {
    const result = await post(`${action}-options`, body);
    expect(result.status).toBe(200);

    return (await readJson(result, Challenge)).challenge;
  };

  const add = async (key = fakeAuthenticator(accounts.origin)) => {
    const response = key.register(await challenge("register"));
    const result = await post("register", { name: "Laptop", response });
    expect(result.status).toBe(200);

    return { key, ...(await readJson(result, Added)) };
  };

  const approve = async (key: ReturnType<typeof fakeAuthenticator>, options?: ChallengeRequest) => {
    const result = await post("assert", {
      response: key.assert(await challenge("assert", options)),
    });

    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({});
  };

  return {
    id,
    userId,
    sessionId: signedIn.session.id,
    jar,
    headers,
    token,
    post,
    remove,
    challenge,
    add,
    approve,
  };
};
