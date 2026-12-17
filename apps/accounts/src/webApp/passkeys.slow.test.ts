import { expect } from "bun:test";
import { eq } from "drizzle-orm";
import { Schema } from "effect";
import { webChallenge } from "../db/schema.ts";
import { type Accounts, randomNoiseKey, readJson, startAccounts } from "../testing/harness.ts";
import { postgresSuite } from "../testing/postgresTests.ts";
import { fakeAuthenticator } from "./fakeAuthenticator.ts";
import { listPasskeys } from "./passkeys.ts";
import { passkeyBrowser } from "./testing.ts";

const { beforeAll, afterAll, test } = postgresSuite();

const path = "/v1/account/passkeys";

const Challenge = Schema.Struct({ challenge: Schema.String });

const Added = Schema.Struct({ passkeyId: Schema.String });

let accounts: Accounts;

let nextId = 0;

beforeAll(async () => {
  accounts = await startAccounts({ webApp: true });
}, 60_000);

afterAll(() => accounts.stop());

const browser = (id = ++nextId) => passkeyBrowser(accounts, id);

const refused = async (response: Response) => {
  expect(response.status).toBe(403);
  expect(await response.json()).toHaveProperty("_tag", "PasskeyRequired");
};

const statuses = async (...requests: Array<Promise<Response>>) =>
  (await Promise.all(requests)).map((r) => r.status).sort((a, b) => a - b);

test("passkeys need the issuer's browser sign-in and exact Origin, never a Bearer session", async () => {
  const { headers, token, post } = await browser();

  for (const supplied of [
    { cookie: headers.cookie },
    { ...headers, origin: "https://web.example" },
    { ...headers, authorization: `Bearer ${token}` },
    { origin: accounts.origin, authorization: `Bearer ${token}` },
  ]) {
    expect(
      (await accounts.call("POST", `${path}/register-options`, { headers: supplied })).status
    ).toBe(401);
  }

  await refused(await post("assert-options"));
  const options = await post("register-options", {});
  expect(await options.json()).toMatchObject({
    rp: { id: new URL(accounts.origin).hostname },
    authenticatorSelection: { userVerification: "required" },
  });
});

test("challenges belong to the sign-in and to their ceremony; registration is single-use", async () => {
  const first = await browser();
  const second = await browser(first.id);
  const key = fakeAuthenticator(accounts.origin);
  const challenge = await first.challenge("register");
  const body = { name: "Laptop", response: key.register(challenge) };
  expect((await second.post("register", body)).status).toBe(400);
  expect((await first.post("assert", { response: key.assert(challenge) })).status).toBe(400);
  const { passkeyId } = await readJson(await first.post("register", body), Added);
  await first.approve(key, { removePasskey: passkeyId });
  expect((await first.remove(passkeyId)).status).toBe(204);
  expect((await first.post("register", body)).status).toBe(400);
  const expired = await first.challenge("register");
  await accounts.db
    .update(webChallenge)
    .set({ expiresAt: new Date(0) })
    .where(eq(webChallenge.challenge, expired));
  expect(
    (await first.post("register", { name: "Phone", response: key.register(expired) })).status
  ).toBe(400);
  expect(await listPasskeys(accounts.db, first.userId)).toHaveLength(0);
});

test("only one racing GitHub-only enrollment can become the first passkey", async () => {
  const owner = await browser();
  const [a, b] = await Promise.all([owner.challenge("register"), owner.challenge("register")]);

  const complete = (challenge: string) =>
    owner.post("register", {
      name: "Phone",
      response: fakeAuthenticator(accounts.origin).register(challenge),
    });

  expect(await statuses(complete(a), complete(b))).toEqual([200, 403]);
  expect(await listPasskeys(accounts.db, owner.userId)).toHaveLength(1);
});

test("registration and assertion both require user verification and the issuer's origin and RP ID", async () => {
  const owner = await browser();
  const key = fakeAuthenticator(accounts.origin);

  const bad = [
    { userVerified: false },
    { origin: "https://web.example" },
    { rpId: "example" },
    { crossOrigin: true },
  ];

  for (const opts of bad) {
    const response = key.register(await owner.challenge("register"), opts);
    expect((await owner.post("register", { response, name: "Laptop" })).status).toBe(400);
  }

  await owner.add(key);

  for (const opts of bad) {
    const response = key.assert(await owner.challenge("assert"), opts);
    expect((await owner.post("assert", { response })).status).toBe(400);
  }

  await refused(await owner.post("register-options"));
});

test("the stored public key verifies an assertion; a bad signature spends its challenge", async () => {
  const owner = await browser();
  const { key } = await owner.add();
  const other = await browser();
  const { key: otherKey } = await other.add();
  const challenge = await owner.challenge("assert");
  const signed = otherKey.assert(challenge);
  const response = { ...signed, id: key.id, rawId: key.id };
  expect((await owner.post("assert", { response })).status).toBe(400);
  expect((await owner.post("assert", { response: key.assert(challenge) })).status).toBe(400);
  expect(
    (await owner.post("assert", { response: otherKey.assert(await owner.challenge("assert")) }))
      .status
  ).toBe(400);
  const third = await browser();
  expect(
    (
      await third.post("register", {
        name: "Duplicate",
        response: key.register(await third.challenge("register")),
      })
    ).status
  ).toBe(400);
  await refused(await owner.post("register-options"));
});

test("one existing-key assertion authorizes one registration in the same sign-in, even with a zero counter", async () => {
  const owner = await browser();
  const other = await browser(owner.id);
  const { key, passkeyId } = await owner.add();
  const listing = await listPasskeys(accounts.db, owner.userId);
  expect(listing).toMatchObject([{ passkeyId, name: "Laptop" }]);
  expect(listing[0]?.createdAt).toBeString();
  expect(listing[0]).not.toHaveProperty("lastUsedAt");
  await refused(await owner.post("register-options"));
  const options = await owner.post("assert-options", {});
  expect(await options.clone().json()).toMatchObject({
    rpId: new URL(accounts.origin).hostname,
    userVerification: "required",
    allowCredentials: [{ id: key.id }],
  });
  const { challenge } = await readJson(options, Challenge);
  const body = { response: key.assert(challenge, { counter: 0 }) };
  expect((await other.post("assert", body)).status).toBe(400);
  expect(await statuses(owner.post("assert", body), owner.post("assert", body))).toEqual([
    200, 400,
  ]);
  expect(await listPasskeys(accounts.db, owner.userId)).toEqual(listing);
  const [details] = await listPasskeys(accounts.db, owner.userId, true);
  expect(details?.lastUsedAt).toBeString();
  await refused(await other.post("register-options"));
  const both = await Promise.all([owner.post("register-options"), owner.post("register-options")]);
  expect(both.map((r) => r.status).sort((a, b) => a - b)).toEqual([200, 403]);
  const allowed = both.find((r) => r.ok);

  if (!allowed) throw new Error("Expected one approval");
  const registration = await readJson(allowed, Challenge);
  const response = fakeAuthenticator(accounts.origin).register(registration.challenge);
  expect((await owner.post("register", { response, name: "Phone" })).status).toBe(200);
  expect((await listPasskeys(accounts.db, owner.userId)).map((k) => k.name)).toEqual([
    "Laptop",
    "Phone",
  ]);
  await refused(await owner.post("register-options"));
});

test("an OIDC assertion never approves adding a key; the stored counter must advance", async () => {
  const owner = await browser();
  const { key } = await owner.add();
  const challenge = await owner.challenge("assert", { continue: randomNoiseKey() });
  const step = await owner.post("assert", { response: key.assert(challenge, { counter: 3 }) });
  expect(step.status).toBe(400);
  expect(await step.json()).toHaveProperty("_tag", "InvalidGrant");
  const stale = key.assert(await owner.challenge("assert"), { counter: 3 });
  expect((await owner.post("assert", { response: stale })).status).toBe(400);
  await refused(await owner.post("register-options"));
});

test("a mismatched user handle and an expired approval cannot authorize a second key", async () => {
  const owner = await browser();
  const { key } = await owner.add();
  const response = key.assert(await owner.challenge("assert"));
  response.response.userHandle = randomNoiseKey();
  expect((await owner.post("assert", { response })).status).toBe(400);
  await refused(await owner.post("register-options"));
  await owner.approve(key);
  await accounts.db
    .update(webChallenge)
    .set({ expiresAt: new Date(0) })
    .where(eq(webChallenge.sessionId, owner.sessionId));
  await refused(await owner.post("register-options"));
});

test("removing a passkey needs a fresh assertion for this action, key and sign-in", async () => {
  const owner = await browser();
  const other = await browser(owner.id);
  const { key, passkeyId } = await owner.add();
  await refused(await owner.remove(passkeyId));
  await owner.approve(key);
  await refused(await owner.remove(passkeyId));
  const second = await owner.add();
  await owner.approve(key, { removePasskey: passkeyId });
  await accounts.db
    .update(webChallenge)
    .set({ expiresAt: new Date(0) })
    .where(eq(webChallenge.sessionId, owner.sessionId));
  await refused(await owner.remove(passkeyId));
  await owner.approve(key, { removePasskey: passkeyId });
  await refused(await other.remove(passkeyId));
  await refused(await owner.remove(second.passkeyId));
  await refused(await owner.post("register-options"));
  expect(await statuses(owner.remove(passkeyId), owner.remove(passkeyId))).toEqual([204, 403]);
  expect(await listPasskeys(accounts.db, owner.userId)).toMatchObject([
    { passkeyId: second.passkeyId },
  ]);
});

test("removing the approving passkey invalidates an enrollment already in flight", async () => {
  const owner = await browser();
  const { key, passkeyId } = await owner.add();
  await owner.approve(key);
  await owner.add();
  await owner.approve(key);
  const challenge = await owner.challenge("register");
  await owner.approve(key, { removePasskey: passkeyId });
  expect((await owner.remove(passkeyId)).status).toBe(204);
  const response = fakeAuthenticator(accounts.origin).register(challenge);
  await refused(await owner.post("register", { response, name: "Tablet" }));
  expect(await listPasskeys(accounts.db, owner.userId)).toHaveLength(1);
});

test("a discarded approval cannot block a fresh first passkey on an unbound Account", async () => {
  const owner = await browser();
  const { key, passkeyId } = await owner.add();
  await owner.approve(key);
  await owner.approve(key, { removePasskey: passkeyId });
  expect((await owner.remove(passkeyId)).status).toBe(204);
  const replacement = await owner.add();
  expect((await listPasskeys(accounts.db, owner.userId)).map((k) => k.passkeyId)).toEqual([
    replacement.passkeyId,
  ]);
});
