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
  expect(
    store.admit(first, claims(first, 1, start + 1000, start + 1000), start + 1000)
  ).toMatchObject({ reason: "unlinked" });
  store.bind(null, start + 1000, "host");
  expect(store.pending()).toMatchObject([
    { device: { id: browser.id } },
    { device: { name: "browser-2" } },
  ]);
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

test.each(["disable", "idle", "binding gone", "Account switch"])(
  "unlinking a disconnected browser after %s blocks its key for good",
  (cause) => {
    using db = new Database(":memory:");
    const store = webAppStore(db);
    bind(store, first, start);
    const browser = accepted(store.admit(first, claims(first, 1, start, start), start));
    const now = start + (cause === "idle" ? 15 : 1) * day;

    switch (cause) {
      case "disable":
        store.bind(null, now, "host");
        bind(store, first, now);
        break;
      case "idle":
        store.expire(now);
        break;
      case "binding gone": {
        const prior = store.current();

        if (!prior) throw new Error("missing binding");
        store.gone(prior, now);
        bind(store, first, now);
        break;
      }

      case "Account switch":
        bind(store, second, now);
        break;
    }

    const [removed] = store.list(now);

    if (!removed?.unlinkedAt) throw new Error("expected an inactive browser");
    expect(store.unlink(browser.id, now + 500)).toEqual(removed);

    const refused = (current: WebAppStore, person: WebAppAccount, at: number) => {
      expect(current.admit(person, claims(person, 1, at, at), at)).toMatchObject({
        reason: "unlinked",
      });
    };

    refused(store, cause === "Account switch" ? second : first, now + 1000);
    store.bind(null, now + day, "host");
    bind(store, first, now + day);
    refused(store, first, now + day);
    expect(store.list(now + 15 * day)).toEqual([]);
    using reopened = Database.deserialize(db.serialize());
    const restored = webAppStore(reopened);
    refused(restored, first, now + 15 * day);
    bind(restored, second, now + 16 * day);
    refused(restored, second, now + 16 * day);
  }
);

const openBrowser = (store: WebAppStore, now: number) => {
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

  browsers.feed([{ relayAddress, noiseKey, deviceName: statement.deviceName }]);
  browsers.commit(first, statement)?.(session);
  const [caller] = served;

  if (!caller) throw new Error("browser was not served");

  return { browsers, caller, statement, session, peers, [Symbol.dispose]: () => browsers.stop() };
};

test("unlinking an old device id cuts off the same key's new session after a fresh ceremony", () => {
  using db = new Database(":memory:");
  const store = webAppStore(db);
  const now = Math.floor(Date.now() / 1000) * 1000;
  const then = now - 15 * day;
  bind(store, first, then);
  const old = accepted(store.admit(first, claims(first, 1, then, then), then));
  store.expire(now - day);
  using open = openBrowser(store, now);
  expect(open.caller.id).not.toBe(old.id);
  expect(open.browsers.unlink(old.id)?.id).toBe(old.id);
  expect(open.session.isClosed).toBe(true);
  expect(open.peers.at(-1)).toEqual([]);
  expect(store.active()).toEqual([]);
  expect(store.admit(first, claims(first, 1, now, now), now)).toMatchObject({ reason: "unlinked" });
});

test("a self-unlink tombstones now but keeps its relay peer across a feed until the reply is written", () => {
  using db = new Database(":memory:");
  const store = webAppStore(db);
  const now = Math.floor(Date.now() / 1000) * 1000;
  bind(store, first, now);
  using open = openBrowser(store, now);
  const { browsers, caller, statement, session, peers } = open;
  const { relayAddress, noiseKey } = statement.cnf;
  expect(browsers.unlink(caller.id, caller)?.unlinkedAt).toBeString();
  expect(store.blocked(noiseKey)).toBe(true);
  expect(store.pending()).toMatchObject([{ device: { id: caller.id } }]);
  expect(browsers.commit(first, statement)).toBeNull();
  browsers.feed([]);
  expect(session.isClosed).toBe(false);
  expect(peers.at(-1)).toEqual([relayAddress]);
  session.end();
  expect(peers.at(-1)).toEqual([]);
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
  expect(store.pending()).toMatchObject([{ device: { id: browser.id } }]);
  store.bind(null, now, "host");
  bind(store, first, now);

  for (const auth of [start, expiry])
    expect(store.admit(first, claims(first, 1, now, auth), now)).toMatchObject({
      reason: "passkey-stale",
    });
  const back = accepted(store.admit(first, claims(first, 1, now, expiry + 1000), now));
  expect(back.id).not.toBe(browser.id);
  expect(store.pending()).toMatchObject([
    { device: { id: browser.id } },
    { device: { id: back.id } },
  ]);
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
  expect(store.pending()).toHaveLength(16);
});

test("recent removals are bounded, then pruned without losing blocks, idle cutoffs or arrivals", () => {
  using db = new Database(":memory:");
  const store = webAppStore(db);
  bind(store, first, start);

  for (let key = 1; key <= 50; key++) {
    const item = accepted(store.admit(first, claims(first, key, start, start), start));
    store.unlink(item.id, start);
  }

  expect(store.list(start)).toHaveLength(16);
  accepted(store.admit(first, claims(first, 51, start, start), start));
  accepted(store.admit(first, claims(first, 52, start + day, start), start + day));
  store.expire(start + 14 * day);
  store.bind(null, start + 14 * day, "host");
  expect(store.list(start + 14 * day).map((item) => item.name)).toEqual([
    "browser-51",
    "browser-52",
  ]);
  const now = start + 29 * day;
  const restored = webAppStore(db);
  bind(restored, first, now);
  expect(restored.list(now)).toEqual([]);
  expect(restored.pending()).toHaveLength(52);
  expect(restored.admit(first, claims(first, 1, now, now), now)).toMatchObject({
    reason: "unlinked",
  });
  expect(restored.admit(first, claims(first, 51, now, start), now)).toMatchObject({
    reason: "passkey-stale",
  });
  accepted(restored.admit(first, claims(first, 52, now, start), now));
});

test("a full unacknowledged arrival queue stops new admissions but not renewals, and acknowledgement frees a slot", () => {
  using db = new Database(":memory:");
  const store = webAppStore(db);
  bind(store, first, start);
  const current = accepted(store.admit(first, claims(first, 1, start, start), start));

  for (let key = 2; key <= 128; key++) {
    const item = accepted(store.admit(first, claims(first, key, start, start), start));
    store.unlink(item.id, start);
  }

  const next = claims(first, 129, start, start);
  expect(store.admit(first, next, start)).toMatchObject({ reason: "browser-limit" });
  expect(accepted(store.admit(first, claims(first, 1, start, start), start)).id).toBe(current.id);
  const [arrival] = store.pending();

  if (!arrival) throw new Error("missing arrival");
  store.acknowledge(arrival.id);
  expect(accepted(store.admit(first, next, start)).name).toBe(next.deviceName);
});

test("arrival pacing survives a restart and releases only the pushes outside its rolling minute", () => {
  using db = new Database(":memory:");
  const store = webAppStore(db);

  for (const at of [0, 1000, 2000]) expect(store.allowArrivalPush(first, start + at)).toBe(true);
  const restored = webAppStore(db);
  expect(restored.allowArrivalPush(first, start + 59999)).toBe(false);
  expect(restored.allowArrivalPush(second, start + 59999)).toBe(true);
  expect(restored.allowArrivalPush(first, start + 60000)).toBe(true);
  expect(restored.allowArrivalPush(first, start + 60000)).toBe(false);
});

test("a Host upgrades old removal history before pruning its device rows", () => {
  using db = new Database(":memory:");
  const store = webAppStore(db);
  bind(store, first, start);
  const blocked = accepted(store.admit(first, claims(first, 1, start, start), start));
  accepted(store.admit(first, claims(first, 2, start, start), start));
  store.unlink(blocked.id, start + day);
  store.expire(start + 14 * day);
  // Before the separate key history table, restrictions lived only on removed device rows.
  db.exec("DROP TABLE web_app_tombstones");
  const restored = webAppStore(db);
  const now = start + 29 * day;
  expect(restored.list(now)).toEqual([]);
  expect(restored.admit(first, claims(first, 1, now, now), now)).toMatchObject({
    reason: "unlinked",
  });
  expect(restored.admit(first, claims(first, 2, now, start), now)).toMatchObject({
    reason: "passkey-stale",
  });
});
