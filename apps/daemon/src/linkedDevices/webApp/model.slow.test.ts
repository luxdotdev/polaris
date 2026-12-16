import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import {
  type LinkedDevice,
  PersonId,
  WebAppAccount,
  WebAppStatementClaims,
  WebAppStatementRejected,
} from "@polaris/protocol";
import { RelayAddress } from "@polaris/protocol/relay";
import {
  acceptHandshake,
  generateStaticKeyPair,
  RelayInitiator,
} from "@polaris/protocol/relay/party";
import { DeviceSession } from "../session.ts";
import { Browsers } from "./browsers.ts";
import { webAppStore, type WebAppStore } from "./store.ts";

const day = 86_400_000;

const start = Date.UTC(2026, 0, 1);

const account = (login: string) =>
  new WebAppAccount({
    issuer: "https://accounts.test",
    personId: PersonId.make(login),
    login,
    name: login,
  });

const first = account("first");

const second = account("second");

const bind = (store: WebAppStore, person: WebAppAccount, now: number) =>
  store.bind({ account: person, id: crypto.randomUUID() }, now, "host");

const noise = (key: number) => Buffer.alloc(32, key).toString("base64url");

const claims = (person: WebAppAccount, key: number, now: number, ceremony: number, address = key) =>
  new WebAppStatementClaims({
    iss: person.issuer,
    aud: person.issuer,
    sub: person.personId,
    iat: now / 1000,
    exp: now / 1000 + 900,
    auth_time: ceremony / 1000,
    amr: ["passkey"],
    deviceName: `browser-${key}`,
    cnf: {
      noiseKey: noise(key),
      relayAddress: RelayAddress.make(Buffer.alloc(16, address).toString("base64url")),
    },
  });

const accepted = (result: ReturnType<WebAppStore["admit"]>) => {
  if (result instanceof WebAppStatementRejected) throw result;

  return result.browser;
};

test("an explicit unlink survives disabling, restarting and binding another Account, but disabling alone does not block keys", () => {
  using db = new Database(":memory:");
  const store = webAppStore(db);
  bind(store, first, start);
  const browser = accepted(store.admit(first, claims(first, 1, start, start), start));
  accepted(store.admit(first, claims(first, 2, start, start), start));
  store.unlink(browser.id, start);
  store.bind(null, start, "host");
  expect(store.pending()).toEqual([]);
  const restored = webAppStore(db);

  for (const person of [first, second]) {
    bind(restored, person, start + day);
    expect(
      restored.admit(person, claims(person, 1, start + day, start + day), start + day)
    ).toMatchObject({ reason: "unlinked" });
    accepted(restored.admit(person, claims(person, 2, start + day, start), start + day));
    expect(restored.active().map((item) => item.name)).toEqual(["browser-2"]);
  }
});

test("a self-unlink tombstones now but keeps its relay peer across a feed until the reply is written", () => {
  using db = new Database(":memory:");
  const store = webAppStore(db);
  const now = Math.floor(Date.now() / 1000) * 1000;
  bind(store, first, now);
  const statement = claims(first, 1, now, now);
  const { relayAddress, noiseKey } = statement.cnf;
  const served: LinkedDevice[] = [];
  const peers: Array<ReadonlyArray<RelayAddress>> = [];

  const browsers = new Browsers(store, {
    serve: (_, browser) => served.push(browser),
    changed: () => {},
    announce: () => {},
    peersChanged: () => peers.push(browsers.peers()),
  });

  const host = generateStaticKeyPair();
  const init = new RelayInitiator(generateStaticKeyPair(), host.publicKey).init;

  const session = new DeviceSession(relayAddress, acceptHandshake(host, init, () => true).session, {
    send: () => Promise.resolve(),
    ended: (ended) => browsers.ended(ended),
  });

  try {
    browsers.feed([{ relayAddress, noiseKey, deviceName: statement.deviceName }]);
    browsers.commit(first, statement)?.(session);
    const [caller] = served;

    if (!caller) throw new Error("browser was not served");
    expect(browsers.unlink(caller.id, caller)?.unlinkedAt).toBeString();
    expect(store.blocked(noiseKey)).toBe(true);
    expect(browsers.commit(first, statement)).toBeNull();
    browsers.feed([]);
    expect(session.isClosed).toBe(false);
    expect(peers.at(-1)).toEqual([relayAddress]);
    session.end();
    expect(peers.at(-1)).toEqual([]);
  } finally {
    browsers.stop();
    session.end();
  }
});

test("a late sweep requires a ceremony strictly after the idle deadline, not after the sweep", () => {
  using db = new Database(":memory:");
  const store = webAppStore(db);
  bind(store, first, start);
  const browser = accepted(store.admit(first, claims(first, 1, start, start), start));
  const expiry = start + 14 * day;
  expect(store.expire(expiry - 1)).toEqual([]);
  const now = expiry + day;
  expect(store.expire(now).map((item) => item.id)).toEqual([browser.id]);
  expect(store.pending()).toEqual([]);
  store.bind(null, now, "host");
  bind(store, first, now);

  for (const auth of [start, expiry])
    expect(store.admit(first, claims(first, 1, now, auth), now)).toMatchObject({
      reason: "passkey-stale",
    });
  const back = accepted(store.admit(first, claims(first, 1, now, expiry + 1000), now));
  expect(back.id).not.toBe(browser.id);
  expect(store.pending()).toMatchObject([{ device: { id: back.id } }]);
});

test("at 16 browsers only a returning key at the same address can renew, and its new idle deadline holds", () => {
  using db = new Database(":memory:");
  const store = webAppStore(db);
  bind(store, first, start);

  for (let i = 1; i <= 16; i++) accepted(store.admit(first, claims(first, i, start, start), start));
  const now = start + day;
  expect(store.admit(first, claims(first, 17, now, now), now)).toMatchObject({
    reason: "browser-limit",
  });
  expect(store.admit(first, claims(first, 1, now, now, 17), now)).toMatchObject({
    reason: "address",
  });
  const renewed = accepted(store.admit(first, claims(first, 1, now, start), now));
  expect(store.pending()).toHaveLength(16);
  store.expire(start + 14 * day);
  expect(store.active()).toEqual([renewed]);
  expect(store.pending()).toHaveLength(1);
});
