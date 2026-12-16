import { expect } from "bun:test";
import { eq } from "drizzle-orm";
import { Schema } from "effect";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { webSpentRefresh } from "../db/schema.ts";
import { challengeOf } from "../signIn/index.ts";
import {
  type Accounts,
  CookieJar,
  randomNoiseKey,
  readJson,
  startAccounts,
  TEST_WEB_ORIGIN,
  TEST_WEB_SECRET,
} from "../testing/harness.ts";
import { postgresSuite } from "../testing/postgresTests.ts";
import { digest } from "./context.ts";
import { fakeAuthenticator } from "./fakeAuthenticator.ts";
import { passkeyBrowser } from "./testing.ts";
import { sign } from "./tokens.ts";

const { beforeAll, afterAll, test } = postgresSuite();

const callback = `${TEST_WEB_ORIGIN}/api/auth/callback`;

const app = "polaris-web-app";

const acr = "urn:polaris:acr:passkey";

const discovery = "/.well-known/openid-configuration";

const person = { id: 901, login: "juno", name: "Juno", emails: [] };

const gateway = "https://gateway.example/mcp";

const Metadata = Schema.Struct({
  issuer: Schema.String,
  authorization_endpoint: Schema.String,
  token_endpoint: Schema.String,
  jwks_uri: Schema.String,
  userinfo_endpoint: Schema.String,
  end_session_endpoint: Schema.String,
  revocation_endpoint: Schema.String,
  scopes_supported: Schema.Array(Schema.String),
});

const Tokens = Schema.Struct({
  access_token: Schema.String,
  id_token: Schema.String,
  refresh_token: Schema.String,
});

const Challenge = Schema.Struct({ challenge: Schema.String });

let accounts: Accounts;

let metadata: typeof Metadata.Type;

beforeAll(async () => {
  accounts = await startAccounts({ webApp: true, mcpResources: [gateway] });
  metadata = await readJson(await accounts.call("GET", discovery), Metadata);
}, 60_000);

afterAll(() => accounts.stop());

const authorization = (verifier: string, overrides: Record<string, string> = {}) => {
  const url = new URL(metadata.authorization_endpoint);
  url.search = new URLSearchParams({
    client_id: app,
    redirect_uri: callback,
    response_type: "code",
    scope: "openid profile web-app offline_access",
    state: "test-state",
    nonce: "test-nonce",
    code_challenge_method: "S256",
    code_challenge: challengeOf(verifier),
    resource: accounts.origin,
    ...overrides,
  }).toString();

  return url.toString();
};

const form = (url: string, body: Record<string, string>, secret = TEST_WEB_SECRET) =>
  fetch(url, {
    method: "POST",
    body: new URLSearchParams(body),
    headers: {
      authorization: `Basic ${btoa(`${app}:${new URLSearchParams({ s: secret }).toString().slice(2)}`)}`,
    },
    redirect: "manual",
  });

const exchange = (code: string, verifier: string, secret?: string) =>
  form(
    metadata.token_endpoint,
    { grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: callback },
    secret
  );

const refresh = (token: string) =>
  form(metadata.token_endpoint, { grant_type: "refresh_token", refresh_token: token });

const codeOf = (url: string) => {
  const back = new URL(url);
  expect(back.origin + back.pathname).toBe(callback);
  expect(back.searchParams.get("state")).toBe("test-state");
  expect(back.searchParams.has("access_token")).toBe(false);

  return Schema.decodeUnknownSync(Schema.NonEmptyString)(back.searchParams.get("code"));
};

const begin = async (jar: CookieJar, overrides: Record<string, string> = {}) => {
  accounts.github.signInAs(person);
  const verifier = randomNoiseKey();
  const { url } = await accounts.browse(authorization(verifier, overrides), jar);

  return { verifier, url };
};

const post = (
  jar: CookieJar,
  action: string,
  body: {
    continue?: string;
    response?: ReturnType<ReturnType<typeof fakeAuthenticator>["register" | "assert"]>;
    name?: string;
  } = {}
) =>
  accounts.call("POST", `/v1/account/passkeys/${action}`, {
    headers: { cookie: jar.header(), origin: accounts.origin },
    body,
  });

const registerBrowser = (token: string, noiseKey: string) =>
  accounts.call("POST", "/v1/web-app/browsers", {
    token,
    body: { noiseKey, relayAddress: randomNoiseKey().slice(0, 22), deviceName: "Test browser" },
  });

test("Web App access is opt-in and shares OAuth discovery endpoints with the Gateway", async () => {
  const off = await startAccounts();

  try {
    for (const path of [discovery, "/v1/hosts", "/v1/account", "/v1/web-app/browsers", "/account"])
      expect((await off.call("GET", path)).status).toBe(404);
  } finally {
    await off.stop();
  }

  const oauth = await accounts.call("GET", "/.well-known/oauth-authorization-server");
  expect(await oauth.json()).toMatchObject({
    issuer: accounts.origin,
    authorization_endpoint: metadata.authorization_endpoint,
    token_endpoint: metadata.token_endpoint,
    jwks_uri: metadata.jwks_uri,
    revocation_endpoint: metadata.revocation_endpoint,
  });
  expect(await (await accounts.call("GET", discovery)).json()).toMatchObject({
    issuer: accounts.origin,
    id_token_signing_alg_values_supported: ["EdDSA"],
    acr_values_supported: [acr],
    code_challenge_methods_supported: ["S256"],
    response_types_supported: ["code"],
    subject_types_supported: ["public"],
  });

  for (const scope of ["web-app", "openid", "profile", "offline_access", "agent"])
    expect(metadata.scopes_supported).toContain(scope);
  expect((await fetch(metadata.jwks_uri)).headers.get("cache-control")).toContain("public");
});

test("authorization refuses other resources, unregistered redirects, other grants and non-S256 requests before sign-in", async () => {
  for (const bad of [
    { resource: gateway },
    { resource: "" },
    { redirect_uri: `${callback}/` },
    { redirect_uri: `${callback}?extra` },
    { response_type: "token" },
    { scope: "openid agent web-app" },
    { scope: "openid profile" },
    { code_challenge_method: "plain" },
    { code_challenge: "" },
    { max_age: "-1" },
  ]) {
    const response = await fetch(authorization(randomNoiseKey(), bad), { redirect: "manual" });
    expect(response.status).toBe(400);
    expect(response.headers.get("location")).toBeNull();
  }
});

test("GitHub alone yields a signed, scoped token but no browser statement or Account session", async () => {
  const { url, verifier } = await begin(new CookieJar());
  const code = codeOf(url);
  expect((await exchange(code, verifier, "incorrect")).status).toBe(401);
  const results = await Promise.all([exchange(code, verifier), exchange(code, verifier)]);
  expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([200, 400]);
  const success = results.find((r) => r.ok);

  if (!success) throw new Error("No token response");
  const tokens = await readJson(success, Tokens);
  const keys = createRemoteJWKSet(new URL(metadata.jwks_uri));

  const { payload: id } = await jwtVerify(tokens.id_token, keys, {
    issuer: accounts.origin,
    audience: app,
    algorithms: ["EdDSA"],
  });

  expect(id).toMatchObject({
    preferred_username: person.login,
    name: person.name,
    nonce: "test-nonce",
    amr: ["github"],
  });
  expect(id["acr"]).not.toBe(acr);

  const { payload: access } = await jwtVerify(tokens.access_token, keys, {
    issuer: accounts.origin,
    audience: accounts.origin,
    typ: "at+jwt",
    algorithms: ["EdDSA"],
  });

  expect(access).toMatchObject({
    sub: id.sub,
    azp: app,
    sid: id["sid"],
    exp: Number(access.iat) + 900,
    amr: ["github"],
  });
  const token = tokens.access_token;
  expect((await registerBrowser(token, randomNoiseKey())).status).toBe(403);
  expect((await accounts.call("GET", "/v1/hosts", { token })).status).toBe(200);

  for (const path of ["/v1/me", "/v1/account", "/v1/web-app/browsers", "/v1/remote-agents"])
    expect((await accounts.call("GET", path, { token })).status).toBe(401);
  expect((await accounts.call("GET", "/v1/hosts", { token: tokens.id_token })).status).toBe(401);

  const info = await fetch(metadata.userinfo_endpoint, {
    headers: { authorization: `Bearer ${token}` },
  });

  expect(await info.json()).toMatchObject({ sub: id.sub, preferred_username: person.login });
});

test("client_secret_basic accepts the Web App library's form-encoded username and password", async () => {
  const { url, verifier } = await begin(new CookieJar());

  const credentials =
    "polaris%2Dweb%2Dapp:test%2Donly%2Dweb%2Dapp%2Dconfidential%2Dclient+%2B%26%3A%25";

  const reply = await fetch(metadata.token_endpoint, {
    method: "POST",
    headers: { authorization: `Basic ${btoa(credentials)}` },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: codeOf(url),
      code_verifier: verifier,
      redirect_uri: callback,
    }),
  });

  expect(reply.status).toBe(200);
});

test("a code needs its own verifier and a failed attempt spends it", async () => {
  const { url, verifier } = await begin(new CookieJar());
  const code = codeOf(url);
  expect((await exchange(code, randomNoiseKey())).status).toBe(400);
  expect((await exchange(code, verifier)).status).toBe(400);
});

test("only an assertion finishes step-up; rotation preserves the ceremony, and logout revokes the grant and browser", async () => {
  const jar = new CookieJar();
  const { url, verifier } = await begin(jar, { acr_values: acr, max_age: "300" });
  const page = new URL(url);
  expect(page.pathname).toBe("/account");

  const continuation = Schema.decodeUnknownSync(Schema.NonEmptyString)(
    page.searchParams.get("continue")
  );

  const startAssertion = () => post(jar, "assert-options", { continue: continuation });
  expect((await startAssertion()).status).toBe(403);
  const key = fakeAuthenticator(accounts.origin);
  const creation = await readJson(await post(jar, "register-options"), Challenge);
  expect(
    (await post(jar, "register", { response: key.register(creation.challenge), name: "Laptop" }))
      .status
  ).toBe(200);
  expect((await exchange(continuation, verifier)).status).toBe(400);

  const assert = async () => {
    const options = await readJson(await startAssertion(), Challenge);

    return post(jar, "assert", { response: key.assert(options.challenge) });
  };

  const back = await readJson(await assert(), Schema.Struct({ redirect: Schema.String }));
  expect((await assert()).status).toBe(400);
  const tokens = await readJson(await exchange(codeOf(back.redirect), verifier), Tokens);
  const keys = createRemoteJWKSet(new URL(metadata.jwks_uri));

  const { payload: id } = await jwtVerify(tokens.id_token, keys, {
    issuer: accounts.origin,
    audience: app,
  });

  expect(id).toMatchObject({ acr, amr: ["passkey"], nonce: "test-nonce" });
  expect(Number(id["auth_time"])).toBeGreaterThan(Date.now() / 1000 - 30);

  const [first, retry] = await Promise.all([
    refresh(tokens.refresh_token),
    refresh(tokens.refresh_token),
  ]);

  const rotated = await readJson(first, Tokens);
  expect(rotated.refresh_token).not.toBe(tokens.refresh_token);
  expect((await readJson(retry, Tokens)).refresh_token).toBe(rotated.refresh_token);

  const { payload: access } = await jwtVerify(rotated.access_token, keys, {
    issuer: accounts.origin,
    audience: accounts.origin,
  });

  expect(access).toMatchObject({ sid: id["sid"], amr: ["passkey"], auth_time: id["auth_time"] });
  const noiseKey = randomNoiseKey();
  const token = rotated.access_token;
  expect((await registerBrowser(token, noiseKey)).status).toBe(200);

  const renew = () =>
    accounts.call("POST", "/v1/web-app/statements", { token, body: { noiseKey } });

  const logout = (hint: string) => form(metadata.end_session_endpoint, { id_token_hint: hint });
  expect((await logout(token)).status).toBe(400);
  expect((await renew()).status).toBe(200);
  const settings = await accounts.call("GET", "/v1/account", { headers: { cookie: jar.header() } });

  const summary = await readJson(
    settings,
    Schema.Struct({
      login: Schema.String,
      passkeys: Schema.Array(Schema.Struct({ name: Schema.String, lastUsedAt: Schema.String })),
      browsers: Schema.Array(Schema.Struct({ current: Schema.Boolean, deviceName: Schema.String })),
      signIns: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          kind: Schema.String,
          method: Schema.String,
          current: Schema.Boolean,
        })
      ),
    })
  );

  expect(summary.login).toBe(person.login);
  expect(summary.passkeys[0]?.name).toBe("Laptop");
  expect(Date.parse(summary.passkeys[0]?.lastUsedAt ?? "")).toBeGreaterThan(0);
  expect(summary.browsers).toEqual([{ current: true, deviceName: "Test browser" }]);
  expect(summary.signIns.find((s) => s.current)).toMatchObject({
    id: id["sid"],
    kind: "web-app",
    method: "passkey",
  });
  expect((await logout(rotated.id_token)).status).toBe(204);
  expect((await renew()).status).toBe(401);
  expect((await refresh(rotated.refresh_token)).status).toBe(400);
  expect((await refresh(tokens.refresh_token)).status).toBe(400);
});

test("revocation and signing out elsewhere end only the selected person's grants", async () => {
  const jar = new CookieJar();
  const { url, verifier } = await begin(jar);
  const tokens = await readJson(await exchange(codeOf(url), verifier), Tokens);
  const other = await accounts.signIn({ id: 902, login: "rhea", name: "Rhea", emails: [] });

  const who = await readJson(
    await accounts.call("GET", "/v1/account", { headers: { cookie: jar.header() } }),
    Schema.Struct({
      signIns: Schema.Array(Schema.Struct({ id: Schema.String, current: Schema.Boolean })),
    })
  );

  const active = who.signIns.find((s) => s.current);

  if (!active) throw new Error("Missing current session");
  const path = `/v1/account/sign-ins/${active.id}`;
  const origin = accounts.origin;
  expect(
    (await accounts.call("DELETE", path, { headers: { cookie: other.jar.header(), origin } }))
      .status
  ).toBe(204);
  expect((await accounts.call("GET", "/v1/hosts", { token: tokens.access_token })).status).toBe(
    200
  );
  expect(
    (
      await accounts.call("DELETE", path, {
        headers: { cookie: jar.header(), origin: TEST_WEB_ORIGIN },
      })
    ).status
  ).toBe(401);
  expect((await form(metadata.revocation_endpoint, { token: tokens.refresh_token })).status).toBe(
    200
  );
  expect((await refresh(tokens.refresh_token)).status).toBe(400);
  const another = await accounts.signIn(person);
  const headers = { cookie: another.jar.header(), origin };

  for (let tab = 0; tab < 2; tab++)
    expect((await accounts.call("DELETE", path, { headers })).status).toBe(204);
  expect((await accounts.call("GET", "/v1/hosts", { token: tokens.access_token })).status).toBe(
    401
  );
  expect(
    (await accounts.call("POST", "/v1/account/sign-ins/sign-out-others", { headers })).status
  ).toBe(204);
  expect((await accounts.call("GET", "/v1/me", { token: another.token })).status).toBe(401);
  expect((await accounts.call("GET", "/v1/account", { headers })).status).toBe(200);
  expect((await accounts.call("GET", "/v1/me", { token: other.token })).status).toBe(200);
});

test("only a logout hint may outlive its token, for the same active sign-in", async () => {
  const { url, verifier } = await begin(new CookieJar());
  const tokens = await readJson(await exchange(codeOf(url), verifier), Tokens);
  const keys = createRemoteJWKSet(new URL(metadata.jwks_uri));
  const { payload } = await jwtVerify(tokens.id_token, keys);
  const past = Math.floor(Date.now() / 1000) - 3600;
  const claims = { sub: payload.sub, sid: payload["sid"], iat: past - 900, exp: past };

  const expired = await sign(accounts.auth, "at+jwt", {
    ...claims,
    scope: "web-app",
    azp: app,
    amr: ["github"],
    auth_time: past,
  });

  expect((await accounts.call("GET", "/v1/hosts", { token: expired })).status).toBe(401);
  const idToken = await sign(accounts.auth, "JWT", { ...claims, aud: app });
  expect((await form(metadata.end_session_endpoint, { id_token_hint: idToken })).status).toBe(204);
  expect((await refresh(tokens.refresh_token)).status).toBe(400);
});

test("Settings distinguishes both native code exchanges from their GitHub browsers", async () => {
  const user = { ...person, id: 950, login: "neptune" };
  const desktop = await accounts.signIn(user);

  const mobile = await accounts.authorize(
    user,
    new CookieJar(),
    randomNoiseKey(),
    "polaris://signed-in"
  );

  expect((await accounts.exchange(mobile.code, mobile.verifier)).status).toBe(200);

  const summary = await accounts.call("GET", "/v1/account", {
    headers: { cookie: desktop.jar.header() },
  });

  const { signIns } = await readJson(
    summary,
    Schema.Struct({
      signIns: Schema.Array(
        Schema.Struct({
          kind: Schema.String,
          deviceName: Schema.NullOr(Schema.String),
          current: Schema.Boolean,
        })
      ),
    })
  );

  expect(signIns).toHaveLength(4);
  expect(signIns).toContainEqual({
    kind: "desktop",
    deviceName: "Polaris Desktop App",
    current: false,
  });
  expect(signIns).toContainEqual({
    kind: "mobile",
    deviceName: "Polaris Mobile App",
    current: false,
  });
  expect(signIns.filter((row) => row.kind === "browser").map((row) => row.deviceName)).toEqual([
    null,
    null,
  ]);
});

test("replaying an ancestor after its successor was spent ends only that refresh family", async () => {
  const jar = new CookieJar();

  const issue = async () => {
    const { url, verifier } = await begin(jar);

    return readJson(await exchange(codeOf(url), verifier), Tokens);
  };

  const first = await issue();
  const independent = await issue();
  const second = await readJson(await refresh(first.refresh_token), Tokens);
  const third = await readJson(await refresh(second.refresh_token), Tokens);
  expect((await refresh(first.refresh_token)).status).toBe(400);
  expect((await refresh(third.refresh_token)).status).toBe(400);
  expect((await refresh(independent.refresh_token)).status).toBe(200);
});

test("after the grace window a replay invalidates the successor even after authorization cleanup", async () => {
  const jar = new CookieJar();
  const { url, verifier } = await begin(jar);
  const first = await readJson(await exchange(codeOf(url), verifier), Tokens);
  const second = await readJson(await refresh(first.refresh_token), Tokens);
  await accounts.db
    .update(webSpentRefresh)
    .set({ retryUntil: new Date(0) })
    .where(eq(webSpentRefresh.hash, digest(first.refresh_token)));
  await begin(jar);
  expect((await refresh(first.refresh_token)).status).toBe(400);
  expect((await refresh(second.refresh_token)).status).toBe(400);
});

test("removing a passkey revokes only browsers and grants from its ceremony, including rotations", async () => {
  const owner = await passkeyBrowser(accounts, 951);
  const { jar } = owner;

  const enroll = async (key: ReturnType<typeof fakeAuthenticator>) => {
    const { url, verifier } = await begin(jar, { acr_values: acr });

    const value = Schema.decodeUnknownSync(Schema.NonEmptyString)(
      new URL(url).searchParams.get("continue")
    );

    const challenge = await owner.challenge("assert", { continue: value });

    const { redirect } = await readJson(
      await owner.post("assert", { response: key.assert(challenge) }),
      Schema.Struct({ redirect: Schema.String })
    );

    const tokens = await readJson(await exchange(codeOf(redirect), verifier), Tokens);
    const rotated = await readJson(await refresh(tokens.refresh_token), Tokens);
    const noiseKey = randomNoiseKey();
    expect((await registerBrowser(rotated.access_token, noiseKey)).status).toBe(200);

    const renew = () =>
      accounts.call("POST", "/v1/web-app/statements", {
        token: rotated.access_token,
        body: { noiseKey },
      });

    return { tokens, rotated, renew };
  };

  const one = await owner.add();
  await owner.approve(one.key);
  const two = await owner.add();
  const a = await enroll(one.key);
  const b = await enroll(two.key);
  await owner.approve(two.key, { removePasskey: one.passkeyId });
  expect((await owner.remove(one.passkeyId)).status).toBe(204);
  expect((await a.renew()).status).toBe(404);
  expect((await refresh(a.tokens.refresh_token)).status).toBe(400);
  expect((await refresh(a.rotated.refresh_token)).status).toBe(400);
  expect((await b.renew()).status).toBe(200);
  expect((await refresh(b.rotated.refresh_token)).status).toBe(200);
});
