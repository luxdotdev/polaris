import { expect } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { createHash } from "node:crypto";
import { Schema } from "effect";
import { WebAppHostFeed, WebAppRecoveryChallenge, webAppRecoveryMessage } from "@polaris/protocol";
import { eq } from "drizzle-orm";
import { webRecovery, webPasskey, webGrant } from "../db/schema.ts";
import { listPasskeys } from "./passkeys.ts";
import { type Accounts, readJson, startAccounts } from "../testing/harness.ts";
import { postgresSuite } from "../testing/postgresTests.ts";
import { fakeAuthenticator } from "./fakeAuthenticator.ts";
import { testHost } from "./host.testing.ts";
import { passkeyBrowser, testGrant } from "./testing.ts";

const { beforeAll, afterAll, describe, test } = postgresSuite();

let accounts: Accounts;

let next = 0;

const path = "/v1/account/passkeys";

const browser = (id = ++next) => passkeyBrowser(accounts, id);

type Owner = Awaited<ReturnType<typeof browser>>;

beforeAll(async () => {
  accounts = await startAccounts({ webApp: true });
}, 60_000);

afterAll(() => accounts.stop());

const machine = (owner: Owner) => {
  const host = testHost(accounts, owner.userId);
  const body = host.signed();
  const bindHost = createHash("sha256").update(body.registration).digest("hex");
  const bind = (token = owner.token) => accounts.call("POST", "/v1/hosts", { token, body });

  return { host, body, bindHost, bind };
};

const refused = async (reply: Response, status: number, tag: string) => {
  expect(reply.status).toBe(status);
  expect(await reply.json()).toHaveProperty("_tag", tag);
};

test("a GitHub bearer with a passkey on file cannot bind; one targeted assertion approves one exact registration and Desktop sign-in", async () => {
  const owner = await browser();
  const other = await browser(owner.id);
  const { key } = await owner.add();
  const a = machine(owner);
  const b = machine(owner);
  await refused(await a.bind(), 403, "HostApprovalRequired");
  await refused(await b.bind(), 403, "HostApprovalRequired");
  const target = { bindHost: a.bindHost };
  expect(await (await owner.post("bind-details", target)).json()).toMatchObject({
    hostId: a.host.hostId,
    name: a.host.name,
    relayAddress: a.host.relayAddress,
  });
  expect((await (await browser()).post("bind-details", target)).status).toBe(400);
  await owner.approve(key);
  await refused(await a.bind(), 403, "HostApprovalRequired");
  await owner.approve(key, target);
  await refused(await b.bind(), 403, "HostApprovalRequired");
  expect((await a.bind(other.token)).ok).toBe(false);
  const bound = await readJson(await a.bind(), Schema.Struct({ hostCapability: Schema.String }));
  expect(
    (
      await accounts.call("DELETE", `/v1/hosts/${a.host.hostId}`, {
        capability: bound.hostCapability,
      })
    ).status
  ).toBe(204);
  await refused(await a.bind(), 403, "HostApprovalRequired");
});

test("a signed-in browser cannot start recovery without a currently bound Host", async () => {
  const owner = await browser();
  await owner.add();
  await refused(await owner.post("recovery-start"), 403, "RecoveryUnavailable");
});

const Started = Schema.Struct({
  code: Schema.String,
  expiresAt: Schema.String,
  options: Schema.Struct({ challenge: Schema.String }),
});

const start = async (owner: Owner) => {
  const asked = Math.floor(Date.now() / 1000);
  const reply = await owner.post("recovery-start");
  const answered = Math.floor(Date.now() / 1000);
  expect(reply.status).toBe(200);

  const {
    code,
    expiresAt,
    options: { challenge },
  } = await readJson(reply, Started);

  const exp = Date.parse(expiresAt) / 1000;
  expect(code).toMatch(/^[0-9A-F]{10}$/);
  // Ten minutes from the second the server started it, whichever that was.
  expect(exp).toBeGreaterThanOrEqual(asked + 600);
  expect(exp).toBeLessThanOrEqual(answered + 600);
  const key = fakeAuthenticator(accounts.origin);

  const complete = (who = owner, verified = true) =>
    who.post("recover", {
      name: "Replacement",
      response: key.register(challenge, { userVerified: verified }),
    });

  const status = (who = owner) => who.post("recovery-status", { challenge });

  return { code, exp, challenge, complete, key, status };
};

type Recovery = Awaited<ReturnType<typeof start>>;

const bound = async (
  owner: Owner,
  key: ReturnType<typeof fakeAuthenticator>,
  m = machine(owner)
) => {
  const { host, bindHost, bind } = m;
  await refused(await bind(), 403, "HostApprovalRequired");
  await owner.approve(key, { bindHost });

  const { hostCapability: capability } = await readJson(
    await bind(),
    Schema.Struct({ hostCapability: Schema.String })
  );

  const base = `/v1/hosts/${host.hostId}`;

  const sign = ({ challenge, exp }: Recovery, changes: Record<string, string | number> = {}) => {
    const approval = JSON.stringify({
      issuer: accounts.origin,
      personId: owner.userId,
      hostId: host.hostId,
      challenge,
      exp,
      ...changes,
    });

    return { approval, key: host.key, sig: host.sign(webAppRecoveryMessage(approval)) };
  };

  const lookup = (code: string) =>
    accounts.call("POST", `${base}/recovery`, { capability, body: { code } });

  const approve = (body: ReturnType<typeof sign>) =>
    accounts.call("POST", `${base}/recovery/approve`, { capability, body });

  const remove = () => accounts.call("DELETE", base, { capability });

  const poll = (tag = "", wait = 0) =>
    accounts.call("GET", `${base}/browsers?wait=${wait}`, {
      capability,
      headers: { "if-none-match": tag },
    });

  return { host, sign, lookup, approve, remove, poll, base, capability };
};

const setup = async () => {
  const owner = await browser();
  const { key, passkeyId } = await owner.add();
  const host = await bound(owner, key);

  return { owner, key, passkeyId, host };
};

test("recovery needs the issuer's signed-in browser, never a bearer or a foreign Origin; starts are limited per Account across sign-ins", async () => {
  const { owner } = await setup();
  const another = await browser(owner.id);

  for (const headers of [
    { cookie: owner.headers.cookie },
    { ...owner.headers, origin: "https://other.example" },
    { ...owner.headers, authorization: `Bearer ${owner.token}` },
    { origin: accounts.origin },
  ]) {
    expect((await accounts.call("POST", `${path}/recovery-start`, { headers })).status).toBe(401);
  }

  const starts = await Promise.all(
    [owner, another, owner, another].map((who) => who.post("recovery-start"))
  );

  expect(starts.map((r) => r.status).sort((a, b) => a - b)).toEqual([200, 200, 200, 429]);
  await refused(await owner.post("recovery-start"), 429, "RecoveryLimit");
  const separate = await setup();
  expect((await separate.owner.post("recovery-start")).status).toBe(200);
});

test("only the bound Account's earlier Host and exact key can approve this issuer, challenge and expiry once", async () => {
  const { owner, key, host } = await setup();
  const other = await setup();
  const recovery = await start(owner);
  const later = await bound(owner, key);
  const { challenge, exp, code } = recovery;

  const renewed = await accounts.call("PUT", host.base, {
    capability: host.capability,
    body: host.host.signed({ name: "New listing" }),
  });

  expect(renewed.status).toBe(204);
  expect(await (await recovery.status()).json()).toEqual({ approved: false });
  expect((await recovery.complete()).status).toBe(400);
  expect((await owner.post("register-options")).status).toBe(403);
  expect((await host.lookup("bogus")).status).toBe(400);
  expect((await other.host.lookup(code)).status).toBe(400);
  expect((await later.lookup(code)).status).toBe(400);
  expect((await later.approve(later.sign(recovery))).status).toBe(400);
  expect((await other.host.approve(other.host.sign(recovery))).status).toBe(400);
  expect(
    (
      await accounts.call("POST", `${host.base}/recovery/approve`, {
        token: owner.token,
        body: host.sign(recovery),
      })
    ).status
  ).toBe(401);
  expect(await readJson(await host.lookup(code), WebAppRecoveryChallenge)).toEqual({
    challenge,
    exp,
  });
  const valid = host.sign(recovery);
  const wrongKey = other.host.sign(recovery, { hostId: host.host.hostId, personId: owner.userId });

  for (const body of [
    wrongKey,
    { ...valid, sig: wrongKey.sig },
    host.sign(recovery, { issuer: "https://elsewhere.example" }),
    host.sign(recovery, { personId: other.owner.userId }),
    host.sign(recovery, { hostId: other.host.host.hostId }),
    host.sign(recovery, { challenge: "A".repeat(43) }),
    host.sign(recovery, { exp: exp + 1 }),
    host.sign(recovery, { exp: 1 }),
    host.sign(recovery, { exp: Number.MAX_SAFE_INTEGER }),
  ]) {
    await refused(await host.approve(body), 400, "InvalidRecovery");
  }

  expect(
    (await Promise.all([host.approve(valid), host.approve(valid)]))
      .map((r) => r.status)
      .sort((a, b) => a - b)
  ).toEqual([204, 400]);
  expect((await host.lookup(code)).status).toBe(400);
  expect(await (await recovery.status()).json()).toEqual({ approved: true });
  const otherSession = await browser(owner.id);
  expect((await recovery.status(otherSession)).status).toBe(400);
  expect((await recovery.complete(otherSession)).status).toBe(400);
  expect(
    (await owner.post("register", { name: "Other", response: recovery.key.register(challenge) }))
      .status
  ).toBe(400);
  expect((await recovery.complete(owner, false)).status).toBe(400);
  expect((await recovery.complete()).status).toBe(400);
  expect(await listPasskeys(accounts.db, owner.userId)).toMatchObject([{ name: "Laptop" }]);
});

test("expiry stops both approval and enrollment; removing and re-binding even the same Host invalidates its approval", async () => {
  const { owner, key, host } = await setup();

  const expire = (r: Recovery) =>
    accounts.db
      .update(webRecovery)
      .set({ expiresAt: new Date(0) })
      .where(eq(webRecovery.challenge, r.challenge));

  const first = await start(owner);
  await expire(first);
  expect((await host.lookup(first.code)).status).toBe(400);
  expect((await host.approve(host.sign(first))).status).toBe(400);
  const second = await start(owner);
  expect((await host.approve(host.sign(second))).status).toBe(204);
  await expire(second);
  expect((await second.complete()).status).toBe(400);
  const m = machine(owner);
  const b = await bound(owner, key, m);
  const third = await start(owner);
  expect((await b.approve(b.sign(third))).status).toBe(204);
  expect((await b.remove()).status).toBe(204);
  const replacement = await bound(owner, key, m);
  expect((await b.approve(b.sign(third))).status).toBe(401);
  expect((await third.complete()).status).toBe(403);
  expect((await replacement.remove()).status).toBe(204);
  expect((await host.remove()).status).toBe(204);
  await refused(await owner.post("recovery-start"), 403, "RecoveryUnavailable");
});

test("recovery with no passkey rows still requires the Host, never a fresh GitHub sign-in", async () => {
  const { owner, host } = await setup();
  await accounts.db.delete(webPasskey).where(eq(webPasskey.userId, owner.userId));
  const fresh = await browser(owner.id);
  await refused(await fresh.post("register-options"), 403, "PasskeyRequired");
  const r = await start(fresh);
  expect((await r.complete()).status).toBe(400);
  expect((await host.approve(host.sign(r))).status).toBe(204);
  expect((await r.complete()).status).toBe(200);
});

test("one recovery replaces lost keys, revokes browser grants and sessions, preserves native sign-ins and notifies every bound Host", async () => {
  const { owner, host, key, passkeyId } = await setup();
  const second = await bound(owner, key);
  const otherSession = await browser(owner.id);
  await owner.approve(key);
  await owner.add();
  const { token, sessionId } = await testGrant(accounts, owner.token, { passkeyId });
  const { noiseKey, relayAddress } = host.host;
  const body = { noiseKey, relayAddress, deviceName: "Laptop" };
  expect((await accounts.call("POST", "/v1/web-app/browsers", { token, body })).status).toBe(200);
  await accounts.db.insert(webGrant).values({
    sessionId,
    kind: "refresh",
    hash: "example",
    expiresAt: new Date(Date.now() + 60_000),
    redirectUri: "",
    state: "",
    challenge: "",
    scope: "web-app",
    authTime: 1,
  });
  const before = await host.poll();
  const tag = before.headers.get("etag") ?? "";
  expect((await readJson(before, WebAppHostFeed)).passkeys).toHaveLength(2);
  const waiting = [host.poll(tag, 30), second.poll(tag, 30)];
  await accounts.polls.parked(2);
  const r = await start(owner);
  const pending = await start(otherSession);
  expect((await host.approve(host.sign(r))).status).toBe(204);
  expect((await second.approve(second.sign(pending))).status).toBe(204);
  const replies = await Promise.all([r.complete(), r.complete()]);
  expect(replies.filter((reply) => reply.ok)).toHaveLength(1);
  const feeds = await Promise.all(waiting);
  const passkeys = await listPasskeys(accounts.db, owner.userId);
  expect(passkeys).toMatchObject([{ name: "Replacement", recovery: true }]);

  for (const feed of feeds)
    expect(await readJson(feed, WebAppHostFeed)).toEqual({ browsers: [], passkeys });

  for (const who of [owner, otherSession])
    expect((await accounts.call("GET", "/v1/account", { headers: who.headers })).status).toBe(401);
  expect((await pending.complete()).status).toBe(401);
  expect((await accounts.call("GET", "/v1/me", { token: owner.token })).status).toBe(200);
  expect(
    (await accounts.call("POST", "/v1/web-app/statements", { token, body: { noiseKey } })).status
  ).toBe(404);
  expect((await accounts.call("POST", "/v1/web-app/browsers", { token, body })).status).toBe(403);
  expect(
    await accounts.db.select().from(webGrant).where(eq(webGrant.sessionId, sessionId))
  ).toEqual([]);
  const fresh = await browser(owner.id);
  await fresh.approve(r.key);
});

describe("concurrent recovery", () => {
  const attempts = gen.array(gen.constantFrom("one", "two"), { minLength: 0, maxLength: 4 });

  propTest(
    "only one of two independently approved registrations across sign-ins can replace the passkeys",
    { maxRuns: 10, timeout: 60_000 },
    property(attempts, async (retries) => {
      const { owner, host } = await setup();
      const one = await start(owner);
      const two = await start(await browser(owner.id));

      for (const r of [one, two]) expect((await host.approve(host.sign(r))).status).toBe(204);
      const batch = [...retries.map((name) => (name === "one" ? one : two)), one, two];
      const results = await Promise.all(batch.map((r) => r.complete()));
      expect(results.every((reply) => [200, 400, 401].includes(reply.status))).toBe(true);
      const winners = batch.filter((_, i) => results[i]?.ok);
      expect(winners).toHaveLength(1);
      const fresh = await browser(owner.id);

      for (const r of winners) await fresh.approve(r.key);
    })
  );
});
