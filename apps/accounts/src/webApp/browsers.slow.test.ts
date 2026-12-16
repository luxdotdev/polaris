import { expect } from "bun:test";
import { WebAppStatementClaims } from "@polaris/protocol";
import { eq } from "drizzle-orm";
import { Schema } from "effect";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { session, webBrowser, webPasskey } from "../db/schema.ts";
import { type Accounts, randomNoiseKey, readJson, startAccounts } from "../testing/harness.ts";
import { postgresSuite } from "../testing/postgresTests.ts";
import { liveBrowsers } from "./browsers.ts";
import { testGrant } from "./testing.ts";

const { afterAll, beforeAll, test } = postgresSuite();

const path = "/v1/web-app/browsers";

const statements = "/v1/web-app/statements";

const Statement = Schema.Struct({ jwt: Schema.String, expiresAt: Schema.String });

const Registered = Schema.Struct({ browserId: Schema.String, statement: Statement });

const day = 86_400;

const now = () => Math.floor(Date.now() / 1000);

let accounts: Accounts;

beforeAll(async () => {
  accounts = await startAccounts({ webApp: true });
}, 60_000);

afterAll(() => accounts.stop());

const signIn = (id: number) =>
  accounts.signIn({
    id,
    login: `person-${id}`,
    name: `Person ${id}`,
    emails: [{ email: `person-${id}@example.com`, primary: true, verified: true }],
  });

const browser = () => ({
  noiseKey: randomNoiseKey(),
  relayAddress: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url"),
  deviceName: "Safari on macOS",
});

const register = (token: string, body = browser()) => accounts.call("POST", path, { token, body });

const renew = (token: string, noiseKey: string) =>
  accounts.call("POST", statements, { token, body: { noiseKey } });

const signOut = (token: string, noiseKey: string) =>
  accounts.call("DELETE", `${path}/current`, { token, body: { noiseKey } });

const list = async (token: string) => (await accounts.call("GET", path, { token })).json();

const refused = async (request: Promise<Response>, status: number, tag: string) => {
  const response = await request;
  expect(response.status).toBe(status);
  expect(await response.json()).toHaveProperty("_tag", tag);
};

const verify = async ({ jwt, expiresAt }: typeof Statement.Type) => {
  const keys = createRemoteJWKSet(new URL("/api/auth/jwks", accounts.origin));

  const { payload } = await jwtVerify(jwt, keys, {
    issuer: accounts.origin,
    audience: accounts.origin,
    algorithms: ["EdDSA"],
    typ: "polaris-web-app+jwt",
  });

  const claims = Schema.decodeUnknownSync(WebAppStatementClaims)(payload);
  expect(claims.exp - claims.iat).toBe(900);
  expect(expiresAt).toBe(new Date(claims.exp * 1000).toISOString());
  expect(payload).not.toHaveProperty("login");

  return claims;
};

test("registration and renewal sign the browser's binding with the registering ceremony", async () => {
  const { token } = await signIn(100);
  const authTime = now() - 120;
  const access = await testGrant(accounts, token, { authTime });
  const body = browser();
  const { browserId, statement } = await readJson(await register(access.token, body), Registered);
  const { noiseKey, relayAddress, deviceName } = body;

  const binding = {
    sub: access.userId,
    auth_time: authTime,
    amr: ["passkey"],
    cnf: { noiseKey, relayAddress },
    deviceName,
  };

  expect(await verify(statement)).toMatchObject(binding);
  expect(await liveBrowsers(accounts.db, access.userId)).toEqual([body]);

  const yesterday = new Date(Date.now() - day * 1000);
  await accounts.db
    .update(webBrowser)
    .set({ lastStatementAt: yesterday })
    .where(eq(webBrowser.id, browserId));
  const later = await testGrant(accounts, token, { passkey: false });
  const renewed = await readJson(await renew(later.token, noiseKey), Statement);
  const claims = await verify(renewed);
  expect(claims).toMatchObject(binding);
  const [row] = await accounts.db.select().from(webBrowser).where(eq(webBrowser.id, browserId));
  expect(row?.lastStatementAt.getTime()).toBeGreaterThan(yesterday.getTime());
  expect(await list(token)).toEqual([
    {
      browserId,
      deviceName,
      current: true,
      createdAt: row?.createdAt.toISOString(),
      lastStatementAt: row?.lastStatementAt.toISOString(),
    },
  ]);
  await refused(renew(statement.jwt, noiseKey), 401, "Unauthorized");
});

test("only a recent assertion of a passkey still on the Account can register", async () => {
  const { token } = await signIn(101);
  const plain = await testGrant(accounts, token, { passkey: false });
  const old = await testGrant(accounts, token, { authTime: now() - 301 });
  const removed = await testGrant(accounts, token);
  await accounts.db.delete(webPasskey).where(eq(webPasskey.id, removed.passkeyId));

  for (const grant of [plain, old, removed]) {
    await refused(register(grant.token), 403, "PasskeyRequired");
  }

  expect(await list(token)).toEqual([]);
});

test("invalid keys, addresses, names and unreadable JSON never register", async () => {
  const { token } = await signIn(102);
  const access = await testGrant(accounts, token);

  for (const invalid of [
    { noiseKey: "short" },
    { relayAddress: "not an address" },
    { deviceName: "" },
    { deviceName: "x".repeat(101) },
    { deviceName: "bad\0name" },
  ]) {
    await refused(register(access.token, { ...browser(), ...invalid }), 400, "InvalidRegistration");
  }

  await refused(accounts.call("POST", path, { token: access.token }), 400, "InvalidRegistration");
  await refused(renew(access.token, "short"), 400, "InvalidRegistration");
  await refused(signOut(access.token, "short"), 400, "InvalidRegistration");
  expect(await list(token)).toEqual([]);
});

test("a ceremony past 30 days needs another step-up, not just a fresh token on renewal", async () => {
  const { token } = await signIn(103);
  const access = await testGrant(accounts, token);
  const body = browser();
  const { browserId } = await readJson(await register(access.token, body), Registered);
  await accounts.db
    .update(webBrowser)
    .set({ authTime: now() - 31 * day })
    .where(eq(webBrowser.id, browserId));
  await refused(renew(access.token, body.noiseKey), 403, "PasskeyRequired");
  const renamed = { ...body, deviceName: "New name" };
  const again = await readJson(await register(access.token, renamed), Registered);
  expect(again.browserId).toBe(browserId);
  expect((await verify(again.statement)).deviceName).toBe(renamed.deviceName);
  expect((await renew(access.token, body.noiseKey)).status).toBe(200);
  expect(await liveBrowsers(accounts.db, access.userId)).toEqual([renamed]);
});

test("only the registering sign-in can renew, re-register or sign out its current key", async () => {
  const first = await signIn(104);
  const second = await signIn(104);
  const a = await testGrant(accounts, first.token);
  const b = await testGrant(accounts, second.token);
  const body = browser();
  const { browserId } = await readJson(await register(a.token, body), Registered);
  expect(await list(second.token)).toMatchObject([{ browserId, current: false }]);
  await refused(renew(b.token, body.noiseKey), 404, "BrowserNotFound");
  await refused(register(b.token, body), 404, "BrowserNotFound");
  await refused(signOut(b.token, body.noiseKey), 404, "BrowserNotFound");
  const other = browser();
  expect((await register(a.token, other)).status).toBe(200);
  expect((await signOut(a.token, body.noiseKey)).status).toBe(204);
  await refused(renew(a.token, body.noiseKey), 404, "BrowserNotFound");
  await refused(register(a.token, body), 404, "BrowserNotFound");
  expect(await liveBrowsers(accounts.db, a.userId)).toEqual([other]);
});

test("Account Settings needs the owner's session; a Web App token cannot list or revoke by ID", async () => {
  const { token } = await signIn(105);
  const access = await testGrant(accounts, token);
  const body = browser();
  await refused(register(token, body), 401, "Unauthorized");
  const { browserId } = await readJson(await register(access.token, body), Registered);

  const remove = (sessionToken: string) =>
    accounts.call("DELETE", `${path}/${browserId}`, { token: sessionToken });

  await refused(renew(token, body.noiseKey), 401, "Unauthorized");
  await refused(signOut(token, body.noiseKey), 401, "Unauthorized");
  await refused(accounts.call("GET", path, { token: access.token }), 401, "Unauthorized");
  await refused(remove(access.token), 401, "Unauthorized");
  const stranger = await signIn(106);
  expect(await list(stranger.token)).toEqual([]);
  await refused(remove(stranger.token), 404, "BrowserNotFound");
  const owner = await signIn(105);
  expect((await remove(owner.token)).status).toBe(204);
  await refused(remove(owner.token), 404, "BrowserNotFound");
  await refused(renew(access.token, body.noiseKey), 404, "BrowserNotFound");
  await refused(register(access.token, body), 404, "BrowserNotFound");
  expect(await list(token)).toEqual([]);
  expect(await liveBrowsers(accounts.db, access.userId)).toEqual([]);
});

test("Account Settings cookies can revoke only on the issuer's own origin", async () => {
  const { token, jar } = await signIn(109);
  const access = await testGrant(accounts, token);
  const body = browser();
  const { browserId } = await readJson(await register(access.token, body), Registered);
  const cookie = jar.header();

  const remove = (origin: string) =>
    accounts.call("DELETE", `${path}/${browserId}`, { headers: { cookie, origin } });

  const listed = await accounts.call("GET", path, { headers: { cookie } });
  // The harness exchanges the code for a separate session from the issuer's cookie.
  expect(await listed.json()).toMatchObject([{ browserId, current: false }]);
  await refused(remove("https://web.example"), 401, "Unauthorized");
  expect((await remove(accounts.origin)).status).toBe(204);
  await refused(renew(access.token, body.noiseKey), 404, "BrowserNotFound");
});

test("idle keys and expired sign-ins leave both lists and stop receiving statements", async () => {
  const { token } = await signIn(107);
  const access = await testGrant(accounts, token);
  const idle = browser();
  const { browserId } = await readJson(await register(access.token, idle), Registered);
  const active = browser();
  expect((await register(access.token, active)).status).toBe(200);
  await accounts.db
    .update(webBrowser)
    .set({ lastStatementAt: new Date(Date.now() - 14 * day * 1000) })
    .where(eq(webBrowser.id, browserId));
  await refused(renew(access.token, idle.noiseKey), 404, "BrowserNotFound");
  expect(await list(token)).toHaveLength(1);
  expect(await liveBrowsers(accounts.db, access.userId)).toEqual([active]);
  const other = await signIn(107);
  await accounts.db
    .update(session)
    .set({ expiresAt: new Date(0) })
    .where(eq(session.id, access.sessionId));
  await refused(renew(access.token, active.noiseKey), 401, "Unauthorized");
  expect(await list(other.token)).toEqual([]);
  expect(await liveBrowsers(accounts.db, access.userId)).toEqual([]);
});

test("an idle key can return only after a ceremony newer than the expiry", async () => {
  const { token } = await signIn(110);
  const time = now();
  const earlier = await testGrant(accounts, token, { authTime: time - 120 });
  const body = browser();
  const { browserId } = await readJson(await register(earlier.token, body), Registered);
  await accounts.db
    .update(webBrowser)
    .set({ lastStatementAt: new Date((time - 60 - 14 * day) * 1000) })
    .where(eq(webBrowser.id, browserId));
  await refused(register(earlier.token, body), 404, "BrowserNotFound");
  const current = await testGrant(accounts, token);
  const updated = await readJson(await register(current.token, body), Registered);
  expect(updated.browserId).toBe(browserId);
  expect((await verify(updated.statement)).auth_time).toBeGreaterThan(time - 60);
  expect((await renew(current.token, body.noiseKey)).status).toBe(200);
});

test("two sign-ins racing for the last slot cannot exceed 16 live keys per Account", async () => {
  const { token } = await signIn(108);
  const a = await testGrant(accounts, token);
  const b = await testGrant(accounts, (await signIn(108)).token);
  const first = browser();
  const { browserId } = await readJson(await register(a.token, first), Registered);

  const results = await Promise.all(
    Array.from({ length: 16 }, (_, i) => register(i % 2 ? a.token : b.token))
  );

  expect(results.filter((r) => r.status === 200)).toHaveLength(15);
  expect(results.filter((r) => r.status === 409)).toHaveLength(1);
  await refused(register(a.token), 409, "BrowserLimit");
  expect((await register(a.token, first)).status).toBe(200);
  expect(await list(token)).toHaveLength(16);
  expect((await accounts.call("DELETE", `${path}/${browserId}`, { token })).status).toBe(204);
  expect((await register(b.token)).status).toBe(200);
  expect(await liveBrowsers(accounts.db, a.userId)).toHaveLength(16);
});
