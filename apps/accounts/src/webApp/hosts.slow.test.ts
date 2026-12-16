import { expect } from "bun:test";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import {
  type SignedWebAppHostRegistration,
  WebAppBrowser,
  WebAppHostFeed,
  WebAppHostListing,
  webAppHostRegistrationMessage,
} from "@polaris/protocol";
import { eq } from "drizzle-orm";
import { Schema } from "effect";
import { webHost, webPasskey } from "../db/schema.ts";
import { type Accounts, randomNoiseKey, readJson, startAccounts } from "../testing/harness.ts";
import { postgresSuite } from "../testing/postgresTests.ts";
import { testGrant, passkeyBrowser } from "./testing.ts";

const { afterAll, beforeAll, test } = postgresSuite();

const Created = Schema.Struct({ hostId: Schema.String, hostCapability: Schema.String });

const path = "/v1/hosts";

let accounts: Accounts;

let nextPerson = 0;

beforeAll(async () => {
  accounts = await startAccounts({ webApp: true });
}, 60_000);

afterAll(() => accounts.stop());

const person = async (passkey = true) => {
  const id = ++nextPerson;
  const login = `person${id}`;

  const { token, jar } = await accounts.signIn({
    id,
    login,
    name: login,
    emails: [{ email: `${login}@example.com`, primary: true, verified: true }],
  });

  const grant = await testGrant(accounts, token, { passkey });

  return { ...grant, session: token, cookie: jar.header() };
};

const host = (personId: string) => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const { x: key } = publicKey.export({ format: "jwk" });

  if (!key) throw new Error("Expected an Ed25519 key");

  // Compute the wire address independently of the server's relayAddress helper.
  const relayAddress = createHash("sha256")
    .update(Buffer.from(key, "base64url"))
    .digest()
    .subarray(0, 16)
    .toString("base64url");

  const hostId: string = crypto.randomUUID();

  const data = {
    v: 1,
    hostId,
    name: "Studio",
    relayAddress,
    relayUrl: "wss://relay.example/v1",
    noiseKey: randomNoiseKey(),
    issuer: accounts.origin,
    personId,
    protocolVersion: 1,
    daemonVersion: "1.2.3",
    issuedAt: new Date().toISOString(),
  };

  const signed = (changes: Partial<typeof data> = {}) => {
    const registration = JSON.stringify({ ...data, ...changes }, null, 2);

    const sig = sign(null, webAppHostRegistrationMessage(registration), privateKey).toString(
      "base64url"
    );

    return { key, registration, sig };
  };

  return { ...data, signed };
};

const post = (token: string, body: Partial<SignedWebAppHostRegistration>) =>
  accounts.call("POST", path, { token, body });

const bind = async (token: string, body: SignedWebAppHostRegistration) =>
  readJson(await post(token, body), Created);

const list = async (token: string) =>
  readJson(await accounts.call("GET", path, { token }), Schema.Array(WebAppHostListing));

const poll = (hostId: string, capability: string, etag = "", wait = 0) =>
  accounts.call("GET", `${path}/${hostId}/browsers?wait=${wait}`, {
    capability,
    headers: { "if-none-match": etag },
  });

const problem = async (response: Response, status: number, tag: string) => {
  expect(response.status).toBe(status);
  expect(await response.json()).toHaveProperty("_tag", tag);
};

test("only a signed, fresh registration for this issuer and this person binds the Host", async () => {
  const owner = await person();
  const studio = host(owner.userId);
  const envelope = studio.signed();
  const other = host(owner.userId);

  const invalid = [
    {},
    { ...envelope, registration: "{" },
    { ...envelope, registration: `${envelope.registration} ` },
    { ...envelope, key: `${envelope.key}=` },
    { ...envelope, sig: other.signed().sig },
    studio.signed({ relayAddress: other.relayAddress }),
    studio.signed({ personId: "someone-else" }),
    studio.signed({ issuer: "https://another.example" }),
    studio.signed({ issuedAt: "not a date" }),
    studio.signed({ issuedAt: new Date(Date.now() - 301_000).toISOString() }),
    studio.signed({ issuedAt: new Date(Date.now() + 60_000).toISOString() }),
    studio.signed({ relayUrl: "ws://public.example/v1" }),
    studio.signed({ relayUrl: "wss://user@relay.example/v1" }),
    studio.signed({ noiseKey: "not-a-noise-key" }),
    studio.signed({ name: "" }),
  ];

  for (const body of invalid)
    await problem(await post(owner.session, body), 400, "InvalidRegistration");
  expect(await list(owner.token)).toEqual([]);
  const { hostId, hostCapability } = await bind(owner.session, envelope);
  expect(hostId).toBe(studio.hostId);
  const [stored] = await accounts.db.select().from(webHost).where(eq(webHost.hostId, hostId));
  expect(stored?.capabilityHash).toBe(createHash("sha256").update(hostCapability).digest("hex"));
});

test("binding needs a session and a passkey; the Web App token only lists this person's Hosts by name", async () => {
  const owner = await person(false);
  const other = await person();
  const studio = host(owner.userId);
  const signed = studio.signed();
  await problem(await post(owner.session, signed), 403, "PasskeyRequired");
  await testGrant(accounts, owner.session);
  await problem(await post(owner.token, signed), 401, "Unauthorized");
  const { hostId, hostCapability } = await bind(owner.session, signed);
  const laptop = host(owner.userId);
  await bind(owner.session, laptop.signed({ name: "Air", relayUrl: "ws://127.0.0.1:5000/v1" }));
  await problem(await accounts.call("GET", path, { token: owner.session }), 401, "Unauthorized");
  await problem(
    await accounts.call("DELETE", `${path}/${hostId}`, { token: owner.token }),
    401,
    "Unauthorized"
  );
  await problem(
    await accounts.call("DELETE", `${path}/${hostId}`, { token: other.session }),
    403,
    "PasskeyRequired"
  );
  expect(await list(other.token)).toEqual([]);
  const response = await accounts.call("GET", path, { token: owner.token });
  const rows = await response.json();

  const registeredAt = Schema.decodeUnknownSync(Schema.Array(WebAppHostListing))(rows)[1]
    ?.registeredAt;

  expect(Date.parse(registeredAt ?? "")).not.toBeNaN();
  expect(rows).toEqual([
    expect.objectContaining({ name: "Air", relayUrl: "ws://127.0.0.1:5000/v1" }),
    {
      hostId,
      name: "Studio",
      relayUrl: studio.relayUrl,
      relayAddress: studio.relayAddress,
      noiseKey: studio.noiseKey,
      protocolVersion: 1,
      daemonVersion: "1.2.3",
      registeredAt,
      lastSeenAt: null,
    },
  ]);
  expect((await poll(hostId, hostCapability)).status).toBe(200);
  expect(Date.parse((await list(owner.token))[1]?.lastSeenAt ?? "")).not.toBeNaN();
  await problem(
    await accounts.call("DELETE", `${path}/${hostId}`, { token: owner.session }),
    403,
    "PasskeyRequired"
  );
  await problem(
    await accounts.call("DELETE", `${path}/${hostId}`, {
      headers: { cookie: owner.cookie, origin: accounts.origin },
    }),
    403,
    "PasskeyRequired"
  );
  expect(
    (await accounts.call("DELETE", `${path}/${hostId}`, { capability: hostCapability })).status
  ).toBe(204);
  await problem(await poll(hostId, hostCapability), 401, "Unauthorized");
  expect((await list(owner.token)).map((entry) => entry.name)).toEqual(["Air"]);
});

test("a capability re-registers only its own Host with its original signing identity", async () => {
  const owner = await person();
  const studio = host(owner.userId);
  const { hostId, hostCapability: capability } = await bind(owner.session, studio.signed());
  const laptop = host(owner.userId);
  const another = await bind(owner.session, laptop.signed({ name: "Laptop" }));
  const url = `${path}/${hostId}`;

  const put = (body: SignedWebAppHostRegistration) =>
    accounts.call("PUT", url, { capability, body });

  const changes = {
    name: "Mini",
    relayUrl: "wss://new.example/v1",
    protocolVersion: 2,
    daemonVersion: "2.0.0",
  };

  const updated = studio.signed(changes);
  await problem(await poll(hostId, another.hostCapability), 401, "Unauthorized");
  await problem(
    await accounts.call("DELETE", url, { capability: another.hostCapability }),
    401,
    "Unauthorized"
  );
  await problem(
    await accounts.call("PUT", url, { token: owner.session, body: updated }),
    401,
    "Unauthorized"
  );
  await problem(await put(studio.signed({ hostId: laptop.hostId })), 400, "InvalidRegistration");
  await problem(await put(laptop.signed({ hostId })), 400, "InvalidRegistration");
  await problem(await put({ ...updated, sig: studio.signed().sig }), 400, "InvalidRegistration");
  expect((await put(updated)).status).toBe(204);
  expect((await list(owner.token)).find((row) => row.hostId === hostId)).toMatchObject(changes);
  await problem(await post(owner.session, studio.signed()), 400, "InvalidRegistration");
  await problem(await post(owner.session, laptop.signed({ hostId })), 400, "InvalidRegistration");
  expect((await list(owner.token)).find((row) => row.hostId === hostId)).toMatchObject(changes);
  expect((await poll(hostId, capability)).status).toBe(200);
  expect((await accounts.call("DELETE", url, { capability })).status).toBe(204);
  await problem(await poll(hostId, capability), 401, "Unauthorized");
});

test("two people can bind the same Host ID independently, even concurrently", async () => {
  const left = await person();
  const right = await person();
  const hostId = crypto.randomUUID();
  const a = host(left.userId);
  const b = host(right.userId);

  const [first, second] = await Promise.all([
    bind(left.session, a.signed({ hostId })),
    bind(right.session, b.signed({ hostId })),
  ]);

  expect(await list(left.token)).toMatchObject([{ hostId, noiseKey: a.noiseKey }]);
  expect(await list(right.token)).toMatchObject([{ hostId, noiseKey: b.noiseKey }]);
  expect(
    (await accounts.call("DELETE", `${path}/${hostId}`, { capability: first.hostCapability }))
      .status
  ).toBe(204);
  expect(await list(left.token)).toEqual([]);
  expect((await poll(hostId, second.hostCapability)).status).toBe(200);
});

test("parallel registrations stop at sixteen Hosts; another POST cannot rotate a capability", async () => {
  const owner = await person();
  const machines = Array.from({ length: 17 }, () => host(owner.userId));

  const results = await Promise.all(
    machines.map((machine) => post(owner.session, machine.signed()))
  );

  const refused = results.filter((result) => !result.ok);
  expect(refused).toHaveLength(1);

  for (const result of refused) await problem(result, 409, "HostLimit");
  const first = results.find((result) => result.ok);

  if (!first) throw new Error("Expected a bound Host");
  const { hostId, hostCapability } = await readJson(first, Created);
  await problem(
    await post(owner.session, host(owner.userId).signed({ hostId })),
    400,
    "InvalidRegistration"
  );
  expect((await poll(hostId, hostCapability)).status).toBe(200);
  expect(await list(owner.token)).toHaveLength(16);
});

const tagOf = (response: Response) => {
  const etag = response.headers.get("etag");

  if (!etag) throw new Error("Missing Host feed ETag");

  return etag;
};

test("a waiting Host sees its own browsers and passkeys, not statement renewals or other Accounts", async () => {
  const owner = await person();
  const stranger = await person();
  const { hostId, hostCapability } = await bind(owner.session, host(owner.userId).signed());
  const feed = (etag?: string, wait?: number) => poll(hostId, hostCapability, etag, wait);

  const browser = Schema.decodeUnknownSync(WebAppBrowser)({
    noiseKey: randomNoiseKey(),
    relayAddress: host(owner.userId).relayAddress,
    deviceName: "Laptop",
  });

  const register = (token: string, body: WebAppBrowser) =>
    accounts.call("POST", "/v1/web-app/browsers", { token, body });

  expect((await register(stranger.token, browser)).status).toBe(200);
  const before = await feed();
  const etag = tagOf(before);
  const raw = await before.json();
  const createdAt = Schema.decodeUnknownSync(WebAppHostFeed)(raw).passkeys[0]?.createdAt;
  expect(Date.parse(createdAt ?? "")).not.toBeNaN();
  expect(raw).toEqual({
    browsers: [],
    passkeys: [{ passkeyId: owner.passkeyId, name: "Test passkey", createdAt }],
  });
  const unchanged = await feed(etag);
  expect(unchanged.status).toBe(304);
  expect(tagOf(unchanged)).toBe(etag);

  const waiting = feed(etag, 30);
  await Bun.sleep(50);
  expect((await register(owner.token, browser)).status).toBe(200);
  const after = await waiting;
  expect(tagOf(after)).not.toBe(etag);
  const current = await readJson(after, WebAppHostFeed);
  expect(current.browsers).toEqual([browser]);
  expect(current.passkeys.map((key) => key.passkeyId)).toEqual([owner.passkeyId]);

  const renewal = await accounts.call("POST", "/v1/web-app/statements", {
    token: owner.token,
    body: { noiseKey: browser.noiseKey },
  });

  expect(renewal.status).toBe(200);
  expect((await feed(tagOf(after))).status).toBe(304);

  const renamed = new WebAppBrowser({
    noiseKey: browser.noiseKey,
    relayAddress: browser.relayAddress,
    deviceName: "Work laptop",
  });

  expect((await register(owner.token, renamed)).status).toBe(200);
  const changed = await feed(tagOf(after));
  expect((await readJson(changed, WebAppHostFeed)).browsers).toEqual([renamed]);

  const signOut = await accounts.call("DELETE", "/v1/web-app/browsers/current", {
    token: owner.token,
    body: { noiseKey: browser.noiseKey },
  });

  expect(signOut.status).toBe(204);
  const removed = await feed(tagOf(changed));
  expect((await readJson(removed, WebAppHostFeed)).browsers).toEqual([]);
  expect(tagOf(removed)).toBe(etag);
});

test("signing out everywhere wakes a waiting Host and stops new statements without unbinding", async () => {
  const owner = await person();
  const { hostId, hostCapability } = await bind(owner.session, host(owner.userId).signed());
  const noiseKey = randomNoiseKey();

  const registration = await accounts.call("POST", "/v1/web-app/browsers", {
    token: owner.token,
    body: { noiseKey, relayAddress: host(owner.userId).relayAddress, deviceName: "Laptop" },
  });

  expect(registration.status).toBe(200);
  const before = await poll(hostId, hostCapability);
  const waiting = poll(hostId, hostCapability, tagOf(before), 30);
  await Bun.sleep(50);

  const ended = await accounts.call("POST", "/api/auth/revoke-sessions", {
    headers: { cookie: owner.cookie, origin: accounts.origin },
    body: {},
  });

  expect(ended.status).toBe(200);
  const feed = await readJson(await waiting, WebAppHostFeed);
  expect(feed.browsers).toEqual([]);
  expect(feed.passkeys.map((p) => p.passkeyId)).toEqual([owner.passkeyId]);

  const renewed = await accounts.call("POST", "/v1/web-app/statements", {
    token: owner.token,
    body: { noiseKey },
  });

  await problem(renewed, 401, "Unauthorized");
}, 4000);

test("a passkey change alone wakes the feed, and unbinding cuts off an outstanding poll", async () => {
  const owner = await passkeyBrowser(accounts, 801);
  const first = await owner.add();
  const { hostId, hostCapability } = await bind(owner.token, host(owner.userId).signed());
  const before = await poll(hostId, hostCapability);
  const waiting = poll(hostId, hostCapability, tagOf(before), 30);
  await Bun.sleep(50);
  await owner.approve(first.key);
  const second = await owner.add();
  const after = await waiting;
  expect(tagOf(after)).not.toBe(tagOf(before));
  const feed = await readJson(after, WebAppHostFeed);
  expect(feed.passkeys.map((k) => k.passkeyId)).toEqual([first.passkeyId, second.passkeyId]);
  const pending = poll(hostId, hostCapability, tagOf(after), 30);
  await Bun.sleep(50);

  const removed = await accounts.call("DELETE", `${path}/${hostId}`, {
    capability: hostCapability,
  });

  expect(removed.status).toBe(204);
  await problem(await pending, 401, "Unauthorized");
});

test("only a targeted assertion can remove a listing; binding history survives both removal paths", async () => {
  const owner = await passkeyBrowser(accounts, 802);
  const { key, passkeyId } = await owner.add();
  const bindOne = () => bind(owner.token, host(owner.userId).signed());
  const a = await bindOne();
  const b = await bindOne();

  const remove = (id: string) =>
    accounts.call("DELETE", `${path}/${id}`, { headers: owner.headers });

  await problem(await remove(a.hostId), 403, "PasskeyRequired");
  await owner.approve(key, { removeHost: a.hostId });
  await problem(await owner.remove(passkeyId), 403, "PasskeyRequired");
  await problem(await remove(b.hostId), 403, "PasskeyRequired");
  expect((await remove(a.hostId)).status).toBe(204);
  await problem(await remove(a.hostId), 403, "PasskeyRequired");
  await problem(await poll(a.hostId, a.hostCapability), 401, "Unauthorized");
  expect(
    (await accounts.call("DELETE", `${path}/${b.hostId}`, { capability: b.hostCapability })).status
  ).toBe(204);
  const summary = await accounts.call("GET", "/v1/account", { headers: owner.headers });
  expect(await summary.json()).toMatchObject({ hosts: [], hasBoundHost: true });
  await owner.approve(key, { removePasskey: passkeyId });
  await problem(await owner.remove(passkeyId), 403, "LastPasskeyRequired");
  // Even a legacy Account with no passkeys left cannot bootstrap again after unbinding.
  await accounts.db.delete(webPasskey).where(eq(webPasskey.id, passkeyId));
  await problem(await owner.post("register-options"), 403, "PasskeyRequired");
});
