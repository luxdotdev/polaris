import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { fromBase64Url } from "@polaris/protocol/relay";
import {
  addressOf,
  generateRelayIdentity,
  generateStaticKeyPair,
  RelayInitiator,
  RelaySession,
} from "@polaris/protocol/relay/party";
import { Effect, Option, Redacted } from "effect";
import curve from "noise-handshake/dh";
import { type Log, memoryLog } from "../log.ts";
import { type FakeHost, startFakeHost } from "../testing/host.ts";
import { defaultHandlers } from "../testing/hosts.ts";
import { type FakeRelay, startFakeRelay } from "../testing/relay.ts";
import { rejection } from "../testing/until.ts";
import { LinkError, type LinkTarget } from "./link.ts";
import { linkPool } from "./pool.ts";

let relay: FakeRelay;

beforeAll(() => {
  relay = startFakeRelay();
});

afterAll(() => relay.stop());

/** A registered link to `host`, its route on. */
const linkTo = async (host: FakeHost) => {
  const keys = { identity: generateRelayIdentity(), noise: generateStaticKeyPair() };
  const linkAddress = await addressOf(keys.identity);
  host.allow(linkAddress, Buffer.from(keys.noise.publicKey).toString("base64url"));

  const target: LinkTarget = {
    relayUrl: relay.url,
    keys,
    // SAFETY: a fake Host's address is one the relay gave it.
    hostAddress: host.address,
    hostNoiseKey: Option.getOrThrow(fromBase64Url(host.noiseKey)),
  };

  return { owner: { personId: "p", hostId: crypto.randomUUID(), linkAddress }, target };
};

/** The deadline only guards against a hang: no test here waits for it. */
const summarise = (pool: ReturnType<typeof linkPool>, link: Awaited<ReturnType<typeof linkTo>>) =>
  pool.use(
    link.owner,
    async () => link.target,
    Date.now() + 15_000,
    (open) =>
      Effect.runPromise(open.rpc.client["remoteAgent.summary"]({ token: Redacted.make("t") }))
  );

test("calls arriving together share one link and one handshake", async () => {
  const host = await startFakeHost(relay.url, defaultHandlers);
  const pool = linkPool({ log: memoryLog().log, seen: () => {} });
  const link = await linkTo(host);

  await Promise.all([summarise(pool, link), summarise(pool, link), summarise(pool, link)]);

  expect(host.handshakes).toBe(1);
  expect(host.received).toHaveLength(3);
  pool.closeAll();
  host.stop();
});

test.each([
  ["on the hybrid handshake", "hybrid"],
  ["that predates the hybrid handshake", "classical"],
] as const)(
  "a Host %s answers one of the two inits, and the log names which",
  async (_what, kind) => {
    const host = await startFakeHost(relay.url, defaultHandlers, { handshake: kind });
    const { log, lines } = memoryLog();
    const pool = linkPool({ log, seen: () => {} });
    const link = await linkTo(host);

    await summarise(pool, link);

    expect(host.handshakes).toBe(1);
    expect(host.received).toHaveLength(1);
    expect(lines.filter((line) => line.change === "opened").map((line) => line.handshake)).toEqual([
      kind,
    ]);
    pool.closeAll();
    host.stop();
  }
);

test("the hybrid init an older Host leaves unanswered is wiped once the link opens", async () => {
  const host = await startFakeHost(relay.url, defaultHandlers, { handshake: "classical" });
  const pool = linkPool({ log: memoryLog().log, seen: () => {} });
  const link = await linkTo(host);
  const wiped = spyOn(RelayInitiator.prototype, "dispose");

  try {
    await summarise(pool, link);

    expect(wiped).toHaveBeenCalledTimes(1);
  } finally {
    wiped.mockRestore();
    pool.closeAll();
    host.stop();
  }
});

test("a link that ends wipes its session's transport keys (V-11)", async () => {
  const host = await startFakeHost(relay.url, defaultHandlers);
  const { log, closed } = closingLog();
  const pool = linkPool({ log, seen: () => {} });
  const link = await linkTo(host);
  await summarise(pool, link);
  const wiped = spyOn(RelaySession.prototype, "dispose");

  try {
    pool.closeAll();
    await closed;

    expect(wiped).toHaveBeenCalledTimes(1);
  } finally {
    wiped.mockRestore();
    host.stop();
  }
});

test("a hybrid link wipes the classic init's ephemeral secret too (ENG-1460)", async () => {
  const host = await startFakeHost(relay.url, defaultHandlers, { handshake: "hybrid" });
  const pool = linkPool({ log: memoryLog().log, seen: () => {} });
  const link = await linkTo(host);
  const keyPairs = spyOn(curve, "generateKeyPair");

  try {
    await summarise(pool, link);

    const secrets = keyPairs.mock.results.map((result) => {
      // SAFETY: generateKeyPair returned a NoiseKeyPair on every recorded call.
      const pair = result.value as ReturnType<typeof curve.generateKeyPair>;

      return pair.secretKey;
    });

    expect(secrets.length, "ephemeral-keys-generated").toBeGreaterThanOrEqual(2);
    expect(
      secrets.every((secret) => secret.every((byte) => byte === 0)),
      "all-handshake-ephemeral-secrets-zeroed"
    ).toBe(true);
  } finally {
    keyPairs.mockRestore();
    pool.closeAll();
    host.stop();
  }
});

/** A pool's log, and the fields of its first `closed` line, once it is written. */
const closingLog = () => {
  const { promise: closed, resolve } = Promise.withResolvers<Parameters<Log>[1]>();

  const log: Log = (event, fields) => {
    if (event === "gateway.link" && fields?.change === "closed") resolve(fields);
  };

  return { log, closed };
};

test("a Host that goes offline ends the link at once, and the next call fails offline without waiting", async () => {
  const host = await startFakeHost(relay.url, defaultHandlers);
  const { log, closed } = closingLog();
  const pool = linkPool({ log, seen: () => {} });
  const link = await linkTo(host);
  await summarise(pool, link);

  host.stop();
  expect(await closed).toEqual({ host: link.owner.hostId, change: "closed", why: "presence" });

  // A call that waited for a handshake reply would fail as "timeout".
  const failed = await rejection(summarise(pool, link));
  expect(failed).toBeInstanceOf(LinkError);
  expect(failed).toMatchObject({ reason: "offline" });
});
