/**
 * The Desktop App's sign-in at the Account Server (apps/accounts README, "Signing a device in"):
 * in the person's browser for real GitHub, or followed by hand against the fake GitHub.
 */
import { personBrowser } from "@polaris/accounts/src/testing/remoteAgents.ts";
import { challengeOf } from "@polaris/accounts/src/signIn/index.ts";
import { Schema } from "effect";

const random = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");

const signInUrl = (accounts: string, redirect: string, state: string, verifier: string) => {
  const url = new URL(`${accounts}/sign-in`);
  url.searchParams.set("redirect_uri", redirect);
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", challengeOf(verifier));
  url.searchParams.set("code_challenge_method", "S256");

  return url.toString();
};

const exchange = async (accounts: string, code: string, verifier: string) => {
  const response = await fetch(`${accounts}/v1/sign-in/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, code_verifier: verifier }),
  });

  if (!response.ok) throw new Error(`sign-in token: ${response.status} ${await response.text()}`);

  const { token } = Schema.decodeUnknownSync(Schema.Struct({ token: Schema.String }))(
    await response.json()
  );

  return token;
};

/** Against the fake GitHub, which consents at once as whoever it signs in. */
export const signInFake = async (accounts: string, github: string) => {
  const verifier = random();
  const redirect = "http://127.0.0.1:9/callback";

  const { url } = await personBrowser(accounts, github).follow(
    signInUrl(accounts, redirect, "rig", verifier)
  );

  const code = new URL(url).searchParams.get("code");

  if (!url.startsWith(redirect) || code === null) throw new Error(`sign-in ended at ${url}`);

  return exchange(accounts, code, verifier);
};

/** In the person's browser, back to a loopback listener; waits up to 10 minutes. */
export const signInBrowser = async (accounts: string) => {
  const verifier = random();
  const state = random();
  const { promise, resolve, reject } = Promise.withResolvers<string>();

  const listener = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request) => {
      const back = new URL(request.url);
      const code = back.searchParams.get("code");

      if (
        back.pathname !== "/callback" ||
        code === null ||
        back.searchParams.get("state") !== state
      )
        return new Response("Not this sign-in.", { status: 400 });

      resolve(code);

      return new Response("Signed in to the live rig. You can close this tab.");
    },
  });

  const url = signInUrl(accounts, `http://127.0.0.1:${listener.port}/callback`, state, verifier);
  console.log(`\nSign in as the Desktop App would. Opening:\n  ${url}\n`);
  Bun.spawn(["open", url]);
  const timer = setTimeout(() => reject(new Error("no sign-in within 10 minutes")), 600_000);

  try {
    return await exchange(accounts, await promise, verifier);
  } finally {
    clearTimeout(timer);
    void listener.stop(true);
  }
};
