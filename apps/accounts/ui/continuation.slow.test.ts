/**
 * A first Web App sign-in on an Account with no passkey, through Account Settings' own pages and
 * links against a real Account Server: the continuation survives enrollment and the sign-in ends
 * with a passkey-backed code.
 */
import { expect } from "bun:test";
import { Schema } from "effect";
import { decodeJwt } from "jose";
import { challengeOf } from "../src/signIn/index.ts";
import {
  type Accounts,
  CookieJar,
  randomNoiseKey,
  readJson,
  startAccounts,
  TEST_WEB_ORIGIN,
  TEST_WEB_SECRET,
} from "../src/testing/harness.ts";
import { postgresSuite } from "../src/testing/postgresTests.ts";
import { fakeAuthenticator } from "../src/webApp/fakeAuthenticator.ts";
import type { Authenticator } from "./ceremony.ts";
import { createController } from "./controller.ts";
import { renderScreen } from "./render.ts";
import type { Fetch } from "./request.ts";
import { pageOf } from "./route.ts";
import { toBase64url, toBytes, type CredentialParts } from "./webauthn.ts";

const { beforeAll, afterAll, test } = postgresSuite();

const callback = `${TEST_WEB_ORIGIN}/api/auth/callback`;

const Metadata = Schema.Struct({
  authorization_endpoint: Schema.String,
  token_endpoint: Schema.String,
});

const Tokens = Schema.Struct({ id_token: Schema.String });

let accounts: Accounts;

beforeAll(async () => {
  accounts = await startAccounts({ webApp: true });
}, 60_000);

afterAll(() => accounts.stop());

const buffer = (base64url: string) => toBytes(base64url).slice().buffer;

/** The test authenticator behind the page's `navigator.credentials`, as the browser shapes it. */
const authenticatorOf = (key: ReturnType<typeof fakeAuthenticator>): Authenticator => {
  const challengeOf = (options: CredentialCreationOptions | CredentialRequestOptions) => {
    const challenge = options.publicKey?.challenge;

    if (!(challenge instanceof Uint8Array)) throw new Error("Expected a challenge in bytes");

    return toBase64url(challenge);
  };

  const parts = (id: string, response: CredentialParts["response"]): CredentialParts => ({
    id,
    type: "public-key",
    rawId: buffer(id),
    authenticatorAttachment: "platform",
    getClientExtensionResults: () => ({}),
    response,
  });

  return {
    create: async (options) => {
      const made = key.register(challengeOf(options));

      return parts(made.id, {
        clientDataJSON: buffer(made.response.clientDataJSON),
        attestationObject: buffer(made.response.attestationObject),
        getTransports: () => ["internal"],
      });
    },
    get: async (options) => {
      const used = key.assert(challengeOf(options));

      return parts(used.id, {
        clientDataJSON: buffer(used.response.clientDataJSON),
        authenticatorData: buffer(used.response.authenticatorData),
        signature: buffer(used.response.signature),
        userHandle: null,
      });
    },
  };
};

/** The page's same-origin fetch: this browser's cookies, and the issuer as `Origin`. */
const browserFetch =
  (jar: CookieJar): Fetch =>
  async (path, init) => {
    const headers = new Headers(init?.headers);

    headers.set("cookie", jar.header());
    headers.set("origin", accounts.origin);
    const response = await fetch(`${accounts.origin}${path}`, { ...init, headers });

    jar.keep(response);

    return response;
  };

/**
 * Opens `url` in this browser, follows its redirects, then runs the page's passkey button.
 * Answers the page's markup afterwards and where the page sent the browser.
 */
const visit = async (url: string, jar: CookieJar, authenticator: Authenticator) => {
  const { response, url: landed } = await accounts.browse(url, jar);
  expect(response.status).toBe(200);
  const page = pageOf(new URL(landed));

  if (page === undefined) throw new Error(`Account Settings doesn't serve ${landed}`);
  const went: Array<string> = [];

  const controller = createController({
    fetch: browserFetch(jar),
    authenticator,
    page,
    deviceName: "Safari, macOS",
    navigate: (path) => went.push(path),
    changed: () => undefined,
  });

  await controller.start();
  await controller.runCeremony();

  const markup = renderScreen({
    page,
    server: "Polaris Cloud",
    clock: { now: new Date() },
    ...controller.view(),
  }).text;

  return { landed, markup, went };
};

const hrefOf = (markup: string, label: string) => {
  const href = new RegExp(`href="([^"]+)"[^>]*>${label}<`).exec(markup)?.[1];

  if (href === undefined) throw new Error(`No "${label}" link in the page`);

  return href.replaceAll("&amp;", "&");
};

test("a first sign-in without a passkey adds one through the page's links and finishes signing in", async () => {
  const metadata = await readJson(
    await accounts.call("GET", "/.well-known/openid-configuration"),
    Metadata
  );

  const verifier = randomNoiseKey();
  const authorization = new URL(metadata.authorization_endpoint);

  authorization.search = new URLSearchParams({
    client_id: "polaris-web-app",
    redirect_uri: callback,
    response_type: "code",
    scope: "openid profile web-app offline_access",
    state: "first-sign-in",
    nonce: "n-1",
    code_challenge_method: "S256",
    code_challenge: challengeOf(verifier),
    resource: accounts.origin,
    acr_values: "urn:polaris:acr:passkey",
  }).toString();

  const jar = new CookieJar();
  const authenticator = authenticatorOf(fakeAuthenticator(accounts.origin));
  accounts.github.signInAs({ id: 7301, login: "wren", name: "Wren Ashby", emails: [] });

  // The passkey step finds no passkey and offers to add one.
  const stepUp = await visit(authorization.toString(), jar, authenticator);
  expect(new URL(stepUp.landed).pathname).toBe("/account");
  expect(stepUp.went).toEqual([]);

  // Adding one goes back to this sign-in's passkey step, not to Account Settings.
  const added = await visit(
    `${accounts.origin}${hrefOf(stepUp.markup, "Add a passkey")}`,
    jar,
    authenticator
  );

  expect(added.went).toEqual([`/account${new URL(stepUp.landed).search}`]);

  // That step proves the new passkey and sends the browser back to the Web App with a code.
  const finished = await visit(`${accounts.origin}${added.went[0]}`, jar, authenticator);
  expect(finished.went).toHaveLength(1);
  const back = new URL(finished.went[0] ?? "");

  expect(`${back.origin}${back.pathname}`).toBe(callback);
  expect(back.searchParams.get("state")).toBe("first-sign-in");

  const tokens = await fetch(metadata.token_endpoint, {
    method: "POST",
    headers: {
      authorization: `Basic ${btoa(`polaris-web-app:${new URLSearchParams({ s: TEST_WEB_SECRET }).toString().slice(2)}`)}`,
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: back.searchParams.get("code") ?? "",
      code_verifier: verifier,
      redirect_uri: callback,
    }),
  });

  expect(tokens.status).toBe(200);
  const { id_token } = await readJson(tokens, Tokens);
  expect(decodeJwt(id_token)).toMatchObject({ amr: ["passkey"], nonce: "n-1" });
});
