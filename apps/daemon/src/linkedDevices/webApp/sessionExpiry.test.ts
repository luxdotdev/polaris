import { Database } from "bun:sqlite";
import { expect, jest, test } from "bun:test";
import {
  type LinkedDevice,
  PersonId,
  WebAppAccount,
  WebAppStatementClaims,
} from "@polaris/protocol";
import { RelayAddress, toBase64Url } from "@polaris/protocol/relay";
import {
  acceptHandshake,
  generateStaticKeyPair,
  RelayInitiator,
} from "@polaris/protocol/relay/party";
import { DeviceSession } from "../session.ts";
import { Browsers } from "./browsers.ts";
import { webAppStore } from "./store.ts";

const account = new WebAppAccount({
  issuer: "https://accounts.test",
  personId: PersonId.make("browser-owner"),
  login: "browser-owner",
  name: "Browser owner",
});

const expiry = Date.UTC(2026, 0, 1);

const peer = (index: number) => {
  const device = generateStaticKeyPair();
  const host = generateStaticKeyPair();
  const hello = new RelayInitiator(device, host.publicKey);
  const relayAddress = RelayAddress.make(Buffer.alloc(16, index).toString("base64url"));
  const cnf = { relayAddress, noiseKey: toBase64Url(device.publicKey) };

  const claims = (deadline: number) =>
    new WebAppStatementClaims({
      iss: account.issuer,
      aud: account.issuer,
      sub: account.personId,
      iat: expiry / 1000 - 60,
      exp: deadline / 1000,
      auth_time: expiry / 1000 - 120,
      amr: ["passkey"],
      deviceName: `Browser ${index}`,
      cnf,
    });

  const { session } = acceptHandshake(host, hello.init, () => true);

  return { claims, relayAddress, session };
};

test("the original deadline ends only the unrenewed browser session", () => {
  using db = new Database(":memory:");
  const store = webAppStore(db);
  const served = new Map<RelayAddress, LinkedDevice>();
  const closed: Array<RelayAddress> = [];

  const browsers = new Browsers(store, {
    serve: (session, browser) => served.set(session.peer, browser),
    changed: () => {},
    peersChanged: () => {},
    announce: () => {},
  });

  jest.useFakeTimers();

  try {
    jest.setSystemTime(expiry - 10_000);
    store.bind({ account, id: "expiry-binding" }, Date.now(), "expiry-host");
    const renewing = peer(1);
    const lapsing = peer(2);

    const connect = (p: ReturnType<typeof peer>) => {
      const session = new DeviceSession(p.relayAddress, p.session, {
        send: () => Promise.resolve(),
        ended: (ended) => {
          closed.push(ended.peer);
          browsers.ended(ended);
        },
      });

      const admit = browsers.commit(account, p.claims(expiry));

      if (admit === null) throw new Error("browser admission was refused");
      admit(session);

      return session;
    };

    const kept = connect(renewing);
    connect(lapsing);
    const caller = served.get(renewing.relayAddress);

    if (caller === undefined) throw new Error("the renewing browser was not served");
    const extended = expiry + 20_000;
    expect(browsers.renew(account, caller, renewing.claims(extended))).toEqual({
      expiresAt: new Date(extended).toISOString(),
    });
    jest.advanceTimersByTime(10_000);
    expect(closed).toEqual([lapsing.relayAddress]);
    expect(kept.isClosed).toBe(false);
    jest.advanceTimersByTime(20_000);
    expect(closed).toEqual([lapsing.relayAddress, renewing.relayAddress]);
  } finally {
    browsers.stop();
    jest.useRealTimers();
  }
});
