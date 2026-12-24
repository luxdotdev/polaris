import { createHash } from "node:crypto";
import { expect, test } from "bun:test";
import { Schema } from "effect";
import type { Fetcher } from "../log";
import {
  hideFromVisitor,
  issueSession,
  lapsedSession,
  readSession,
  SESSION_COOKIE,
  SESSION_COOKIE_MAX_AGE_S,
  SESSION_TTL_S,
} from "./adminSession";
import {
  DEV_ORIGIN,
  finishSignIn,
  SIGN_IN_COOKIE,
  SIGN_IN_TTL_S,
  signOut,
  SITE_ORIGIN,
  startSignIn,
  type SignInDeps,
} from "./adminSignIn";
import { adminStore } from "./adminStore";

const ISSUER = "https://accounts.example.test";

const HOST = "https://redis.example.test";

const ADDRESS = "192.0.2.9";

const now = Date.UTC(2026, 11, 9, 12);

const env = {
  NODE_ENV: "production",
  TELEMETRY_ACCOUNT_ISSUER: ISSUER,
  TELEMETRY_ADMIN_SESSION_SECRET: "test-secret-0123456789abcdefghijklmnopqrstuv",
  TELEMETRY_ADMIN_PERSON_IDS: "p_admin,p_other_admin",
  KV_REST_API_URL: HOST,
  KV_REST_API_TOKEN: "synthetic-redis-token",
};

const Commands = Schema.Array(Schema.Array(Schema.Union([Schema.String, Schema.Number])));

const decodeCommands = Schema.decodeUnknownSync(Schema.fromJsonString(Commands));

const decodeExchange = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ code: Schema.String, code_verifier: Schema.String }))
);

function fakeRedis() {
  const keys = new Map<string, string>();
  let offline = false;

  const fetcher: Fetcher = async (url, init) => {
    if (
      url !== `${HOST}/multi-exec` ||
      new Headers(init.headers).get("authorization") !== `Bearer ${env.KV_REST_API_TOKEN}` ||
      offline
    ) {
      return new Response(null, { status: 503 });
    }

    const commands = decodeCommands(await new Response(init.body).text());

    return Response.json(
      commands.map(([op, key, value, ...rest]) => {
        const id = String(key);

        switch (op) {
          case "GET":
            return { result: keys.get(id) ?? null };
          case "SET": {
            if (rest.includes("NX") && keys.has(id)) return { result: null };
            keys.set(id, String(value));

            return { result: "OK" };
          }

          case "INCR": {
            const result = Number(keys.get(id) ?? 0) + 1;
            keys.set(id, String(result));

            return { result };
          }

          default:
            throw new Error(`Unexpected Redis command ${op}`);
        }
      })
    );
  };

  return {
    fetcher,
    stop: () => {
      offline = true;
    },
    clear: () => keys.clear(),
  };
}

function fakeAccounts() {
  const codes = new Map<string, { challenge: string; personId: string }>();
  const lookups: string[] = [];

  const fetcher: Fetcher = async (url, init) => {
    if (url === `${ISSUER}/v1/sign-in/token` && init.method === "POST") {
      const { code, code_verifier } = decodeExchange(await new Response(init.body).text());
      const expected = codes.get(code);
      codes.delete(code);
      const challenge = createHash("sha256").update(code_verifier).digest("base64url");

      if (expected?.challenge === challenge)
        return Response.json({ token: `token-${expected.personId}` });

      return Response.json({ error: "invalid_grant" }, { status: 400 });
    }

    if (url === `${ISSUER}/v1/me`) {
      const personId =
        new Headers(init.headers).get("authorization")?.replace(/^Bearer token-/, "") ?? "";

      lookups.push(personId);

      return Response.json({ personId });
    }

    throw new Error(`Unexpected Account Server request ${url}`);
  };

  const approve = (authUrl: URL, personId: string) => {
    const code = crypto.randomUUID();
    codes.set(code, { challenge: authUrl.searchParams.get("code_challenge") ?? "", personId });
    const callback = new URL(authUrl.searchParams.get("redirect_uri") ?? "");
    callback.searchParams.set("code", code);
    callback.searchParams.set("state", authUrl.searchParams.get("state") ?? "");

    return callback;
  };

  return { fetcher, approve, lookups, codes };
}

function setup() {
  const redis = fakeRedis();
  const accounts = fakeAccounts();

  const instance = (overrides: Partial<SignInDeps> = {}): SignInDeps => ({
    env,
    fetch: accounts.fetcher,
    store: adminStore(env, redis.fetcher),
    now: () => now,
    ...overrides,
  });

  return { redis, accounts, instance };
}

const start = (
  ip: string | undefined,
  deps: SignInDeps,
  overrides: Record<string, string> = {},
  origin = SITE_ORIGIN
) =>
  startSignIn(
    new Request(`${origin}/telemetry/sign-in/start`, {
      method: "POST",
      headers: { origin, ...overrides },
    }),
    ip,
    deps
  );

function valueOf(response: Response, name: string) {
  const cookie = response.headers.getSetCookie().find((header) => header.startsWith(`${name}=`));

  return cookie?.split(";")[0]?.slice(name.length + 1);
}

async function startBrowser(deps: SignInDeps) {
  const response = await start(ADDRESS, deps);
  const pending = valueOf(response, SIGN_IN_COOKIE);

  if (!pending) throw new Error(`Missing pending cookie (HTTP ${response.status})`);
  const url = new URL(response.headers.get("location") ?? "");

  return { response, pending, url };
}

const callbackRequest = (url: URL, cookie?: string) =>
  new Request(url, {
    headers: cookie === undefined ? {} : { cookie: `${SIGN_IN_COOKIE}=${cookie}` },
  });

async function signIn(browser: ReturnType<typeof setup>, personId: string) {
  const { url, pending } = await startBrowser(browser.instance());
  const callback = browser.accounts.approve(url, personId);

  return finishSignIn(callbackRequest(callback, pending), ADDRESS, browser.instance());
}

test("the start response has a fresh state and S256 challenge and a short-lived browser cookie", async () => {
  const { instance } = setup();
  const first = await startBrowser(instance());
  const second = await startBrowser(instance());
  expect(first.response.status).toBe(303);
  expect(first.response.headers.get("cache-control")).toBe("private, no-store");
  expect(first.response.headers.getSetCookie()[0]).toContain(
    "Path=/telemetry/sign-in; Max-Age=600; HttpOnly; Secure; SameSite=Lax"
  );
  expect(`${first.url.origin}${first.url.pathname}`).toBe(`${ISSUER}/sign-in`);
  expect(first.url.searchParams.get("redirect_uri")).toBe(
    `${SITE_ORIGIN}/telemetry/sign-in/callback`
  );
  expect(first.url.searchParams.get("code_challenge_method")).toBe("S256");

  for (const key of ["state", "code_challenge"]) {
    expect(first.url.searchParams.get(key)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(first.url.searchParams.get(key)).not.toBe(second.url.searchParams.get(key));
  }

  expect(first.url.searchParams.has("code_verifier")).toBe(false);
});

test("production will not use a localhost callback; local development can", async () => {
  const { instance } = setup();
  expect((await start(ADDRESS, instance(), {}, DEV_ORIGIN)).status).toBe(404);

  const response = await start(
    ADDRESS,
    instance({ env: { ...env, NODE_ENV: "development" } }),
    {},
    DEV_ORIGIN
  );

  expect(new URL(response.headers.get("location") ?? "").searchParams.get("redirect_uri")).toBe(
    `${DEV_ORIGIN}/telemetry/sign-in/callback`
  );
});

test("a returned code without the matching state cookie is refused before exchange", async () => {
  const { instance, accounts } = setup();
  const { url, pending } = await startBrowser(instance());
  const otherBrowser = await startBrowser(instance());
  const callback = accounts.approve(url, "p_admin");
  const expired = instance({ now: () => now + SIGN_IN_TTL_S * 1000 });

  for (const [given, deps] of [
    [undefined, instance()],
    [otherBrowser.pending, instance()],
    [pending, expired],
  ] as const) {
    const rejected = await finishSignIn(callbackRequest(callback, given), ADDRESS, deps);
    expect(rejected.status).toBe(404);
    expect(rejected.headers.getSetCookie()).toEqual([]);
  }

  expect(accounts.codes.size).toBe(1);
  expect(accounts.lookups).toEqual([]);
  expect((await finishSignIn(callbackRequest(callback, pending), ADDRESS, instance())).status).toBe(
    303
  );
});

test("the callback checks /v1/me once, signs in an admin and never returns the Cloud token", async () => {
  const browser = setup();
  const response = await signIn(browser, "p_admin");
  const session = valueOf(response, SESSION_COOKIE);
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toBe("/telemetry");
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  expect(response.headers.getSetCookie()[0]).toContain(
    `${SIGN_IN_COOKIE}=; Path=/telemetry/sign-in; Max-Age=0`
  );
  expect(response.headers.getSetCookie().join()).not.toContain("token-p_admin");
  expect(await readSession(session, env, now, browser.instance().store)).toEqual({
    personId: "p_admin",
  });
  expect(browser.accounts.lookups).toEqual(["p_admin"]);

  const rejected = await signIn(browser, "p_member");
  expect(rejected.status).toBe(404);
  expect(valueOf(rejected, SESSION_COOKIE)).toBeUndefined();
  expect(browser.accounts.lookups).toEqual(["p_admin", "p_member"]);
});

async function signInReturningTo(browser: ReturnType<typeof setup>, next: string) {
  const startUrl = `${SITE_ORIGIN}/telemetry/sign-in/start?next=${encodeURIComponent(next)}`;
  const headers = { origin: SITE_ORIGIN };

  const started = await startSignIn(
    new Request(startUrl, { method: "POST", headers }),
    ADDRESS,
    browser.instance()
  );

  const authUrl = new URL(started.headers.get("location") ?? "");
  const callback = browser.accounts.approve(authUrl, "p_admin");
  const request = callbackRequest(callback, valueOf(started, SIGN_IN_COOKIE));

  return finishSignIn(request, ADDRESS, browser.instance());
}

test("a lapsed admin signs in again and returns to the dashboard they asked for (ENG-1439)", async () => {
  const browser = setup();
  const signedIn = await signInReturningTo(browser, "/telemetry/latency?range=7d");
  expect(signedIn.headers.get("location")).toBe("/telemetry/latency?range=7d");
  expect(signedIn.headers.getSetCookie().join()).toContain(
    `Path=/telemetry; Max-Age=${SESSION_COOKIE_MAX_AGE_S}`
  );

  const session = valueOf(signedIn, SESSION_COOKIE);
  const expired = now + SESSION_TTL_S * 1000;
  expect(await lapsedSession(session, env, expired, browser.instance().store)).toBe(true);

  browser.redis.clear();
  await signIn(browser, "p_admin");
  expect(await lapsedSession(session, env, expired, browser.instance().store)).toBe(false);
});

test("an off-site or non-dashboard return path is dropped at sign-in", async () => {
  for (const next of ["//evil.example.test/telemetry", "/docs"]) {
    const signedIn = await signInReturningTo(setup(), next);
    expect(signedIn.headers.get("location")).toBe("/telemetry");
  }
});

test("sign-out clears the browser cookie and revokes all signed sessions across instances", async () => {
  const browser = setup();
  const first = valueOf(await signIn(browser, "p_admin"), SESSION_COOKIE);
  const second = valueOf(await signIn(browser, "p_other_admin"), SESSION_COOKIE);
  const worker = browser.instance();
  expect(await hideFromVisitor("/telemetry/latency", first, env, now, worker.store)).toBe(false);
  expect(await hideFromVisitor("/telemetry/stats/both", second, env, now, worker.store)).toBe(
    false
  );

  const logout = (origin: string) =>
    signOut(
      new Request(`${SITE_ORIGIN}/telemetry/sign-out`, {
        method: "POST",
        headers: { origin, cookie: `${SESSION_COOKIE}=${first}` },
      }),
      browser.instance()
    );

  expect((await logout("https://untrusted.example.test")).status).toBe(404);
  expect(await hideFromVisitor("/telemetry/stats/both", second, env, now, worker.store)).toBe(
    false
  );

  const response = await logout(SITE_ORIGIN);
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toBe("/telemetry/sign-in");
  expect(response.headers.getSetCookie()[0]).toContain(
    `${SESSION_COOKIE}=; Path=/telemetry; Max-Age=0`
  );
  expect(await hideFromVisitor("/telemetry/latency", first, env, now, worker.store)).toBe(true);
  expect(await hideFromVisitor("/telemetry/stats/both", second, env, now, worker.store)).toBe(true);
  const fresh = valueOf(await signIn(browser, "p_admin"), SESSION_COOKIE);
  expect(await hideFromVisitor("/telemetry/latency", fresh, env, now, worker.store)).toBe(false);
  browser.redis.clear();
  await signIn(browser, "p_admin");
  expect(await hideFromVisitor("/telemetry/latency", fresh, env, now, worker.store)).toBe(true);
});

test("signing out a lapsed session clears its cookie and revokes no one (ENG-1492)", async () => {
  const browser = setup();
  const lapsed = valueOf(await signIn(browser, "p_admin"), SESSION_COOKIE);
  const later = now + SESSION_TTL_S * 1000;
  const deps = browser.instance({ now: () => later });

  const secret = new TextEncoder().encode(env.TELEMETRY_ADMIN_SESSION_SECRET);
  const generation = (await deps.store?.generation()) ?? "";
  const live = issueSession(secret, "p_other_admin", generation, later);
  const member = issueSession(secret, "p_member", generation, now);

  const logout = (cookie: string | undefined, origin = SITE_ORIGIN) =>
    signOut(
      new Request(`${SITE_ORIGIN}/telemetry/sign-out`, {
        method: "POST",
        headers: { origin, cookie: `${SESSION_COOKIE}=${cookie}` },
      }),
      deps
    );

  for (const refused of [
    await logout(lapsed, "https://untrusted.example.test"),
    await logout(member),
    await logout("garbage"),
  ]) {
    expect(refused.status).toBe(404);
    expect(refused.headers.getSetCookie()).toEqual([]);
  }

  const response = await logout(lapsed);
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toBe("/telemetry/sign-in");
  expect(response.headers.getSetCookie()[0]).toContain(
    `${SESSION_COOKIE}=; Path=/telemetry; Max-Age=0`
  );
  expect(await readSession(live, env, later, deps.store)).toEqual({ personId: "p_other_admin" });
});

test("V-220: signing out a lapsed session also ends every copy of its cookie, and no other", async () => {
  const browser = setup();
  const lapsed = valueOf(await signIn(browser, "p_admin"), SESSION_COOKIE) ?? "";
  const other = valueOf(await signIn(browser, "p_other_admin"), SESSION_COOKIE);
  const later = now + SESSION_TTL_S * 1000;
  const lastDay = later + (SESSION_COOKIE_MAX_AGE_S - 1) * 1000;
  const { store } = browser.instance();

  const logout = () =>
    signOut(
      new Request(`${SITE_ORIGIN}/telemetry/sign-out`, {
        method: "POST",
        headers: { origin: SITE_ORIGIN, cookie: `${SESSION_COOKIE}=${lapsed}` },
      }),
      browser.instance({ now: () => later })
    );

  expect(await lapsedSession(lapsed, env, lastDay, store)).toBe(true);
  expect((await logout()).status).toBe(303);

  // base64url ignores padding, so a copy can be spelled differently and still verify.
  for (const copy of [lapsed, `${lapsed}=`]) {
    expect(await lapsedSession(copy, env, later, store)).toBe(false);
    expect(await lapsedSession(copy, env, lastDay, store)).toBe(false);
  }

  expect((await logout()).status).toBe(404);
  expect(await lapsedSession(other, env, lastDay, store)).toBe(true);
});

test("a lapsed sign-out that can't be recorded says so and keeps the cookie", async () => {
  const browser = setup();
  const lapsed = valueOf(await signIn(browser, "p_admin"), SESSION_COOKIE);
  const { store } = browser.instance();

  if (store === null) throw new Error("Missing store");

  const failed = await signOut(
    new Request(`${SITE_ORIGIN}/telemetry/sign-out`, {
      method: "POST",
      headers: { origin: SITE_ORIGIN, cookie: `${SESSION_COOKIE}=${lapsed}` },
    }),
    browser.instance({
      now: () => now + SESSION_TTL_S * 1000,
      store: { ...store, retire: () => Promise.reject(new Error("down")) },
    })
  );

  expect(failed.status).toBe(503);
  expect(failed.headers.getSetCookie()).toEqual([]);
});

test("production without Redis fails closed, including on an outage", async () => {
  const browser = setup();
  const unconfigured = { ...env, KV_REST_API_TOKEN: undefined };
  expect(
    (await start(ADDRESS, browser.instance({ env: unconfigured, store: adminStore(unconfigured) })))
      .status
  ).toBe(404);
  const existing = valueOf(await signIn(browser, "p_admin"), SESSION_COOKIE);
  browser.redis.stop();
  expect((await start(ADDRESS, browser.instance())).status).toBe(404);
  expect(
    await hideFromVisitor("/telemetry/latency", existing, env, now, browser.instance().store)
  ).toBe(true);
});

test("the socket peer sets the source limit when the Vercel source header is missing", async () => {
  const { instance } = setup();
  const vercel = { ...env, VERCEL: "1" };

  for (let i = 1; i <= 3; i++) {
    expect(
      (await start(ADDRESS, instance({ env: vercel }), { "x-forwarded-for": `198.51.100.${i}` }))
        .status
    ).toBe(303);
  }

  expect(
    (await start(ADDRESS, instance({ env: vercel }), { "x-forwarded-for": "198.51.100.4" })).status
  ).toBe(429);
  expect((await start("192.0.2.10", instance({ env: vercel }))).status).toBe(303);
  expect(
    (await start(undefined, instance(), { "x-vercel-forwarded-for": "192.0.2.1" })).status
  ).toBe(404);
});

test("addresses in one IPv6 /64 share a source budget", async () => {
  const { instance } = setup();

  for (let i = 1; i <= 3; i++) {
    expect((await start(`2001:db8:1:2::${i}`, instance())).status).toBe(303);
  }

  expect((await start("2001:db8:1:2::4", instance())).status).toBe(429);
  expect((await start("2001:db8:1:3::1", instance())).status).toBe(303);
});

test.each([
  ["IPv6 /48", (i: number) => `2001:db8:1:${i.toString(16)}::1`],
  ["IPv4 /24", (i: number) => `198.51.100.${i}`],
])("V-142: neighbours in the admin's %s can't refuse their sign-in", async (_, address) => {
  const { instance, accounts } = setup();

  // Eight neighbours each start as often as they may, then replay one callback until refused.
  for (let i = 1; i <= 8; i++) {
    const first = await start(address(i), instance());

    while ((await start(address(i), instance())).status !== 429);
    const location = first.headers.get("location");

    if (location === null) continue;
    const callback = accounts.approve(new URL(location), "p_member");
    const request = () => callbackRequest(callback, valueOf(first, SIGN_IN_COOKIE));

    while ((await finishSignIn(request(), address(i), instance())).status !== 429);
  }

  const started = await start(address(100), instance());
  expect(started.status).toBe(303);
  const callback = accounts.approve(new URL(started.headers.get("location") ?? ""), "p_admin");
  const request = callbackRequest(callback, valueOf(started, SIGN_IN_COOKIE));
  expect((await finishSignIn(request, address(100), instance())).status).toBe(303);
});

/** One start and callback from its own IPv6 /48, so no source budget is shared. */
async function signInFrom(browser: ReturnType<typeof setup>, network: number, personId: string) {
  const address = `2001:db8:${network.toString(16)}::1`;
  const started = await start(address, browser.instance());

  if (started.status !== 303) return started;

  const callback = browser.accounts.approve(
    new URL(started.headers.get("location") ?? ""),
    personId
  );

  const request = callbackRequest(callback, valueOf(started, SIGN_IN_COOKIE));

  return finishSignIn(request, address, browser.instance());
}

test("starts and refused callbacks from many networks can't lock an admin out (ENG-1419)", async () => {
  const browser = setup();

  for (let i = 1; i <= 201; i++) {
    expect((await signInFrom(browser, i, "p_member")).status).toBe(404);
  }

  expect((await signInFrom(browser, 500, "p_admin")).status).toBe(303);
});

test("sessions issued to admins share one deployment-wide limit", async () => {
  const browser = setup();

  for (let i = 1; i <= 200; i++) {
    expect((await signInFrom(browser, i, "p_admin")).status).toBe(303);
  }

  const refused = await signInFrom(browser, 500, "p_admin");
  expect(refused.status).toBe(429);
  expect(valueOf(refused, SESSION_COOKIE)).toBeUndefined();
});
