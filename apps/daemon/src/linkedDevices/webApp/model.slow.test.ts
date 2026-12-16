import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import {
  type LinkedDevice,
  PersonId,
  WebAppAccount,
  WebAppPasskey,
  WebAppStatementClaims,
  WebAppStatementRejected,
} from "@polaris/protocol";
import { RelayAddress } from "@polaris/protocol/relay";
import {
  acceptHandshake,
  generateStaticKeyPair,
  RelayInitiator,
} from "@polaris/protocol/relay/party";
import { Match } from "effect";
import fc from "fast-check";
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

const actions = fc.record({
  op: fc.constantFrom(
    "connect",
    "return",
    "unlink",
    "advance",
    "feed",
    "ack",
    "disable",
    "rebind",
    "restart"
  ),
  key: fc.integer({ min: 1, max: 3 }),
});

const passkey = (id: number) =>
  new WebAppPasskey({
    passkeyId: String(id),
    name: `passkey-${id}`,
    createdAt: new Date(start).toISOString(),
  });

type Step = typeof actions extends fc.Arbitrary<infer A> ? A : never;

// An independent history of active names, disallowed ceremonies and unacknowledged events (web-app-access.qnt).
const run = (steps: ReadonlyArray<Step>) => {
  using db = new Database(":memory:");
  let store = webAppStore(db);
  let now = start;
  let person = first;
  bind(store, person, now);
  const lastUse = new Map<number, number>();
  const cutoff = new Map<number, number>();
  let previous = 0;
  let pending: string[] = [];

  const remove = (key: number, deadline: number) => {
    lastUse.delete(key);
    cutoff.set(key, deadline);
    pending = pending.filter((item) => item !== `browser-${key}`);
  };

  const connect = (key: number, ceremony: number) => {
    const result = store.admit(person, claims(person, key, now, ceremony), now);

    if (ceremony <= (cutoff.get(key) ?? -1)) {
      expect(result).toBeInstanceOf(WebAppStatementRejected);

      return;
    }

    accepted(result);

    if (!lastUse.has(key)) pending.push(`browser-${key}`);
    lastUse.set(key, now);
  };

  const toggle = (rebind: boolean) => {
    if (rebind) person = person === first ? second : first;
    else store.bind(null, now, "host");
    bind(store, person, now);
    pending = [];
    previous = 0;
    lastUse.clear();
  };

  const feed = (key: number) => {
    store.updatePasskeys(person, [passkey(key)], now);

    if (key !== previous) {
      pending.push(`+${key}`);

      if (previous) pending.push(`-${previous}`);
      previous = key;
    }
  };

  const advance = (weeks: number) => {
    now += weeks * 7 * day;
    store.expire(now);

    for (const [id, last] of lastUse) if (now - last >= 14 * day) remove(id, last + 14 * day);
  };

  for (const { op, key } of steps) {
    switch (op) {
      case "connect":
        connect(key, now);
        break;
      case "return":
        connect(key, now - 14 * day);
        break;
      case "unlink": {
        const existing = store.active().find((item) => item.noiseKey === noise(key));

        if (existing) store.unlink(existing.id, now);

        if (lastUse.has(key)) remove(key, Infinity);
        break;
      }

      case "advance": {
        advance(key);
        break;
      }

      case "feed":
        feed(key);
        break;
      case "ack": {
        const [notice] = store.pending();

        if (notice) store.acknowledge(notice.id);
        pending.shift();
        break;
      }

      case "disable":
        toggle(false);
        break;
      case "rebind":
        toggle(true);
        break;
      case "restart":
        store = webAppStore(db);
        break;
    }

    expect(store.current()?.account).toEqual(person);
    expect(
      store
        .active()
        .map((item) => item.noiseKey)
        .sort()
    ).toEqual([...lastUse.keys()].map(noise).sort());
    expect(
      store.pending().map((item) =>
        Match.value(item).pipe(
          Match.tagsExhaustive({
            BrowserAdmitted: ({ device }) => device.name,
            PasskeyAdded: ({ passkey }) => `+${passkey.passkeyId}`,
            PasskeyRemoved: ({ passkey }) => `-${passkey.passkeyId}`,
          })
        )
      )
    ).toEqual(pending);
  }
};

test("SQLite tracks the model across admissions, acknowledgements, idle expiry, unlink, restart and account changes", () => {
  fc.assert(fc.property(fc.array(actions, { minLength: 15, maxLength: 45 }), run), {
    numRuns: 100,
  });
});
