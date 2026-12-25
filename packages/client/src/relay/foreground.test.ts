/**
 * How long a phone takes to have a session again when its relay socket died while suspended, on
 * a virtual clock: a 60 ms round trip, a dial that costs TCP, TLS and the upgrade, and a socket
 * that swallows everything (ENG-1821).
 */
import { afterAll, afterEach, expect, jest, test } from "bun:test";
import {
  decodeDataFrame,
  encodeControl,
  encodeDataFrame,
  RelayOp,
  relayAddress,
  toBase64Url,
} from "@polaris/protocol/relay";
import {
  acceptHandshake,
  generateRelayIdentity,
  generateStaticKeyPair,
} from "@polaris/protocol/relay/party";
import { Option, Predicate } from "effect";
import { openSession } from "./session.ts";
import { RelaySocket } from "./socket.ts";

const ROUND_TRIP_MS = 60;

const LIMITS = {
  maxMessageBytes: 1 << 20,
  maxPeers: 64,
  messagesPerSecond: 100,
  bytesPerSecond: 1 << 20,
  authTimeoutMs: 5_000,
  idleTimeoutSeconds: 60,
};

const RealWebSocket = globalThis.WebSocket;

afterEach(() => {
  jest.useRealTimers();
  globalThis.WebSocket = RealWebSocket;
});

// Held from before the fake timers: a turn of the real event loop, however the clock stands.
const { port1, port2 } = new MessageChannel();

const turn = () =>
  new Promise<void>((resolve) => {
    port1.onmessage = () => resolve();
    port2.postMessage(null);
  });

afterAll(() => port1.close());

/** Moves the clock 1 ms at a time, letting what is pending settle between, until `done` holds. */
const elapse = async (done: () => boolean) => {
  let ms = 0;

  while (!done()) {
    await turn();

    if (done()) break;
    jest.advanceTimersByTime(1);
    ms += 1;
  }

  return ms;
};

const network = async () => {
  const device = generateRelayIdentity();
  const address = await relayAddress(device.publicKey);
  const hostKeys = generateStaticKeyPair();
  const host = await relayAddress(generateRelayIdentity().publicKey);
  const lines: Array<Line> = [];

  class Line {
    static readonly OPEN = 1;
    readyState = 0;
    bufferedAmount = 0;
    dead = false;
    onmessage: ((event: { data: string | ArrayBuffer }) => void) | null = null;

    constructor() {
      lines.push(this);
      const nonce = toBase64Url(new Uint8Array(32).fill(7));

      // TCP, TLS 1.3 and the upgrade; the relay's greeting comes with the upgrade's answer.
      setTimeout(() => {
        this.readyState = Line.OPEN;
        this.onmessage?.({ data: encodeControl({ t: "challenge", v: 1, nonce, limits: LIMITS }) });
      }, 3 * ROUND_TRIP_MS);
    }

    close() {
      this.readyState = 3;
    }

    send(data: string | Uint8Array) {
      if (this.dead) return;
      setTimeout(() => {
        for (const reply of this.answer(data)) this.onmessage?.({ data: reply });
      }, ROUND_TRIP_MS);
    }

    private answer(data: string | Uint8Array): ReadonlyArray<string | ArrayBuffer> {
      if (Predicate.isString(data))
        return [
          encodeControl({ t: "ready", address }),
          encodeControl({ t: "presence", peer: host, online: true }),
        ];

      const frame = Option.getOrThrow(decodeDataFrame(data));

      if (frame.peer === address) return [encodeControl({ t: "unreachable", peer: address })];
      const { reply } = acceptHandshake(hostKeys, frame.payload, () => true);

      return [new Uint8Array(encodeDataFrame(RelayOp.Forward, host, reply)).buffer];
    }
  }

  Object.defineProperty(globalThis, "WebSocket", {
    value: Line,
    configurable: true,
    writable: true,
  });

  return { device, lines, peer: { address: host, noiseKey: hostKeys.publicKey } };
};

test("a black-holed socket is replaced, and its Host has a session again, in under a second", async () => {
  const { device, lines, peer } = await network();
  jest.useFakeTimers();
  const socket = new RelaySocket({ url: "wss://relay.test/v1", identity: device, reconnect: true });
  const noise = generateStaticKeyPair();
  const progress = { sessions: 0, lost: false };

  const open = () =>
    void openSession(socket, peer, noise).then(() => {
      progress.sessions += 1;
    });

  open();
  await elapse(() => progress.sessions === 1);
  // What a live session does when its socket goes: its Host connects again at once.
  socket.listen(peer.address, {
    record: () => undefined,
    lost: () => {
      progress.lost = true;
      open();
    },
  });

  lines[0]!.dead = true;
  jest.advanceTimersByTime(600_000);
  socket.cameToFront();
  const found = await elapse(() => progress.lost);
  const live = found + (await elapse(() => progress.sessions === 2));

  // The Client's hello takes one more round trip.
  expect(live + ROUND_TRIP_MS).toBeLessThan(1_000);
  // 250 ms before the stand-by, then its dial.
  expect(found).toBe(250 + 3 * ROUND_TRIP_MS);
  expect(lines.length).toBe(2);
  socket.stop();
});
