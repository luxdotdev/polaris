import { expect, test } from "bun:test";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { Schema } from "effect";
import { NextRequest, type NextResponse } from "next/server";
import type { Settings } from "./config.ts";
import { handle } from "./handler.ts";

const app = "https://app.example.test";

const issuer = "https://auth.example.test";

const acr = "urn:polaris:acr:passkey";

const client = "polaris-web-app";

type Claims = Readonly<Record<string, string | number | boolean | null | readonly string[]>>;

const PasskeyRequired = Schema.TaggedStruct("PasskeyRequired", {});

const BrowserLimit = Schema.TaggedStruct("BrowserLimit", {});

const json = (value: Claims) => Buffer.from(JSON.stringify(value)).toString("base64url");

const keys = generateKeyPairSync("ed25519");

const jwt = (claims: Claims) => {
  const body = `${json({ alg: "EdDSA", kid: "test" })}.${json(claims)}`;

  return `${body}.${sign(null, Buffer.from(body), keys.privateKey).toString("base64url")}`;
};

const setup = (
  overrides: Claims = {},
  offlineAtLogout = false,
  jar = new Map<string, string>(),
  fullBrowsers = false
) => {
  const paused = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  let delay = false;
  let generation = "";
  let authorization = new URL(issuer);
  let id = "";
  let rotatedId = "";
  let registered = false;
  let signedOut = false;
  let refreshed = false;
  const proof = { jwt: "short.statement", expiresAt: new Date(Date.now() + 900_000).toISOString() };

  const exchange = (form: URLSearchParams, headers: Headers) => {
    if (
      form.get("resource") !== issuer ||
      decodeURIComponent(atob(headers.get("authorization")?.replace(/^Basic /, "") ?? "")) !==
        `${client}:test-secret`
    )
      return new Response(null, { status: 400 });

    if (form.get("grant_type") === "refresh_token" && form.get("refresh_token") === "rotation-1") {
      refreshed = true;

      return Response.json({
        token_type: "Bearer",
        access_token: "access-2",
        id_token: rotatedId || id,
        refresh_token: "rotation-2",
        expires_in: 900,
      });
    }

    const challenge = createHash("sha256")
      .update(form.get("code_verifier") ?? "")
      .digest("base64url");

    if (
      challenge !== authorization.searchParams.get("code_challenge") ||
      form.get("redirect_uri") !== `${app}/api/auth/callback`
    )
      return new Response(null, { status: 400 });
    const now = Math.floor(Date.now() / 1000);
    id = jwt({
      iss: issuer,
      sub: "user",
      sid: "original",
      preferred_username: "rvale",
      aud: client,
      iat: now,
      exp: now + 900,
      auth_time: now,
      amr: ["passkey"],
      acr,
      nonce: authorization.searchParams.get("nonce"),
      ...overrides,
    });

    return Response.json({
      token_type: "Bearer",
      access_token: "access-1",
      refresh_token: "rotation-1",
      id_token: id,
      expires_in: 900,
    });
  };

  const endSession = (method: string | undefined, form: URLSearchParams) => {
    if (offlineAtLogout) throw new Error("offline");
    signedOut = method === "POST" && form.get("id_token_hint") === id && id !== "";

    return new Response(null, { status: signedOut ? 204 : 400 });
  };

  const config: Settings = {
    app,
    issuer,
    secret: "test-secret",
    fetch: async (url, init) => {
      const headers = new Headers(init.headers);
      const form = init.body instanceof URLSearchParams ? init.body : new URLSearchParams();
      const path = new URL(url).pathname;

      if (path === "/.well-known/openid-configuration")
        return Response.json({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/keys`,
          end_session_endpoint: `${issuer}/end`,
          id_token_signing_alg_values_supported: ["EdDSA"],
        });

      if (path === "/keys")
        return Response.json({
          keys: [{ ...keys.publicKey.export({ format: "jwk" }), kid: "test", alg: "EdDSA" }],
        });

      if (path === "/token") return exchange(form, headers);

      if (path === "/end") return endSession(init.method, form);

      if (headers.get("authorization") !== `Bearer access-${refreshed ? 2 : 1}`)
        return new Response(null, { status: 401 });

      if (delay) {
        paused.resolve();
        await resume.promise;
      }

      if (path === "/v1/hosts") return Response.json([]);

      if (path === "/v1/web-app/browsers" && fullBrowsers)
        return Response.json(BrowserLimit.make({}), { status: 409 });

      if (path === "/v1/web-app/browsers") {
        registered = true;

        return Response.json({ browserId: "b", statement: proof });
      }

      if (path === "/v1/web-app/statements" && registered)
        return Response.json(PasskeyRequired.make({}), { status: 403 });

      return new Response(null, { status: 404 });
    },
  };

  const send = async (
    path: string,
    body?: Readonly<Record<string, string | undefined>>,
    origin = app
  ) => {
    const response = await handle(
      config,
      new NextRequest(`${app}/api/auth/${path}`, {
        method: body ? "POST" : "GET",
        body: body ? JSON.stringify(body) : null,
        headers: {
          origin,
          "x-polaris-session": generation,
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
          cookie: [...jar].map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("; "),
        },
      })
    );

    for (const cookie of response.cookies.getAll()) {
      if (cookie.maxAge === 0) jar.delete(cookie.name);
      else jar.set(cookie.name, cookie.value);
    }

    return response;
  };

  const login = async (invalidState = false) => {
    const redirect = await send("login");
    authorization = new URL(redirect.headers.get("location") ?? "");
    const state = invalidState ? "another" : authorization.searchParams.get("state");
    const result = await send(`callback?code=synthetic&state=${state}`);

    generation = (await send("session", {})).headers.get("x-polaris-session") ?? "";

    return { authorization, result };
  };

  const confirm = (response: Response) =>
    send("session", {
      generation: response.headers.get("x-polaris-session") ?? undefined,
      update: response.headers.get("x-polaris-update") ?? undefined,
    });

  const pause = () => {
    delay = true;

    return { paused: paused.promise, resume: resume.resolve };
  };

  const changeRefreshSubject = () => {
    const now = Math.floor(Date.now() / 1000);
    rotatedId = jwt({
      iss: issuer,
      sub: "other",
      sid: "original",
      aud: client,
      iat: now,
      exp: now + 900,
    });
  };

  return { send, login, jar, ended: () => signedOut, proof, pause, confirm, changeRefreshSubject };
};

const expireAccess = (jar: Map<string, string>) => {
  for (const name of jar.keys()) if (name.startsWith("__Host-polaris-access-")) jar.delete(name);
};

test("a signed refresh for another person is rejected before loading Hosts", async () => {
  const first = setup();
  await first.login();
  expireAccess(first.jar);
  first.changeRefreshSubject();
  const result = await first.send("hosts", {});
  expect(result.status).toBe(401);
  expect(result.headers.has("x-polaris-update")).toBe(false);
});

test("a response already committed before a new callback cannot replace that sign-in's cookies in transit", async () => {
  const first = setup();
  await first.login();
  const { jar } = first;
  expireAccess(jar);
  const before = new Map(jar);
  const inTransit = await first.confirm(await first.send("hosts", {}));
  expect(inTransit.status).toBe(204);
  const next = setup({ sub: "second", sid: "new", preferred_username: "briar" }, false, before);
  await next.login();
  const selected = new Map(before);

  for (const cookie of inTransit.cookies.getAll()) before.set(cookie.name, cookie.value);

  for (const [name, value] of selected) expect(before.get(name)).toBe(value);
  expect(await (await next.send("hosts", {})).json()).toMatchObject({ handle: "briar" });
});

test.each(["sign-out", "replace", "switch"])(
  "a late rotation cannot restore a sign-in after %s",
  async (change) => {
    const first = setup();
    await first.login();
    const { jar } = first;

    expireAccess(jar);
    const { paused, resume } = first.pause();
    const pending = first.send("hosts", {});
    await paused;

    if (change !== "replace") await first.send("logout", {});
    const next = setup({ sub: "second", sid: "new", preferred_username: "briar" }, false, jar);

    if (change !== "sign-out") await next.login();
    const current = [...jar];
    resume();
    const late = await pending;
    expect(late.headers.has("set-cookie")).toBe(false);
    expect(late.headers.has("x-polaris-update")).toBe(true);
    const refused = await first.confirm(late);
    expect(refused.status).toBe(401);
    expect(refused.headers.has("set-cookie")).toBe(false);
    expect([...jar]).toEqual(current);
    expect((await first.send("hosts", {})).status).toBe(401);
    const result = await next.send("hosts", {});

    if (change === "sign-out") expect(result.status).toBe(401);
    else expect(await result.json()).toMatchObject({ handle: "briar" });
  }
);

const checkCookie = async (response: NextResponse, rotation: string) => {
  const cookie = response.cookies
    .getAll()
    .find(({ name }) => name.startsWith("__Host-polaris-refresh-"));

  expect(cookie).toMatchObject({
    value: rotation,
    secure: true,
    httpOnly: true,
    sameSite: "strict",
    path: "/",
  });
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(await response.clone().text()).not.toContain(rotation);
  expect(response.headers.get("location") ?? "").not.toContain(rotation);
};

test("discovery, S256, signed passkey ID token and rotation keep tokens out of the page", async () => {
  const { login, jar, send, ended, proof, confirm } = setup();
  const { authorization, result } = await login();
  expect(Object.fromEntries(authorization.searchParams)).toMatchObject({
    response_type: "code",
    client_id: client,
    scope: "openid profile offline_access web-app",
    resource: issuer,
    code_challenge_method: "S256",
    acr_values: acr,
    max_age: "300",
    redirect_uri: `${app}/api/auth/callback`,
  });
  expect(result.headers.get("location")).toBe(`${app}/`);
  await checkCookie(result, "rotation-1");
  expireAccess(jar);
  const hosts = await send("hosts", {});
  expect(hosts.headers.has("set-cookie")).toBe(false);
  expect(hosts.headers.get("x-polaris-update")).not.toContain("rotation-2");
  await checkCookie(await confirm(hosts), "rotation-2");
  expect((await confirm(hosts)).status).toBe(401);
  const account = jar.get("__Host-polaris-account");
  expect(await hosts.json()).toEqual({ account, handle: "rvale", hosts: [] });

  const device = {
    account,
    noiseKey: "n".repeat(43),
    relayAddress: "r".repeat(22),
    deviceName: "Browser",
  };

  const registered = await send("statement", device);
  expect(await registered.json()).toEqual(proof);
  expect((await confirm(registered)).status).toBe(204);
  expect((await send("statement", device)).status).toBe(403);
  expect((await send("logout", {}, "https://site.example.test")).status).toBe(403);
  expect(ended()).toBe(false);
  expect((await send("logout", {})).status).toBe(204);
  expect(ended()).toBe(true);
  expect(jar.size).toBe(0);
  expect((await send("hosts", {})).status).toBe(401);
});

test.each([
  { nonce: "different" },
  { sid: null },
  { amr: ["github"] },
  { aud: "other" },
  { auth_time: 1 },
  { stateMismatch: true },
])("rejects an unrelated or insufficient sign-in: %o", async (claims) => {
  const { login, jar } = setup(claims);
  const { result } = await login("stateMismatch" in claims);
  expect(result.headers.get("location")).toBe(`${app}/?signin=failed`);
  expect(jar.size).toBe(0);
});

test("sign-out clears every browser cookie when the Account Server is unavailable", async () => {
  const { login, jar, send } = setup({}, true);
  await login();
  expect([...jar.values()]).toContain("rotation-1");
  expect((await send("logout", {})).status).toBe(502);
  expect(jar.size).toBe(0);
  expect((await send("hosts", {})).status).toBe(401);
});

test("a new sign-in to the same Account cannot reuse the previous browser registration", async () => {
  const first = setup();
  const second = setup({ sid: "new" });
  await first.login();
  await second.login();
  const previous = first.jar.get("__Host-polaris-account");
  expect(previous).not.toBe(second.jar.get("__Host-polaris-account"));

  const stale = await second.send("statement", {
    account: previous,
    noiseKey: "n".repeat(43),
    relayAddress: "r".repeat(22),
    deviceName: "Browser",
  });

  expect(stale.status).toBe(401);
});

test("a 17th browser keeps the Account Server's BrowserLimit instead of a gateway failure", async () => {
  const { login, jar, send } = setup({}, false, new Map(), true);
  await login();

  const response = await send("statement", {
    account: jar.get("__Host-polaris-account"),
    noiseKey: "n".repeat(43),
    relayAddress: "r".repeat(22),
    deviceName: "Browser",
  });

  expect(response.status).toBe(409);
  expect(Schema.is(BrowserLimit)(await response.json())).toBe(true);
});
