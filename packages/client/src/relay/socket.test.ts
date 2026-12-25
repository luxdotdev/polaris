import { afterEach, describe, expect, test } from "bun:test";
import {
  decodeDataFrame,
  encodeControl,
  type RelayAddress,
  relayAddress,
  toBase64Url,
} from "@polaris/protocol/relay";
import { generateRelayIdentity } from "@polaris/protocol/relay/party";
import { Option, Predicate } from "effect";
import { PROBE_TIMEOUT_MS, RelaySocket, type RelaySocketSchedule } from "./socket.ts";

const LIMITS = {
  maxMessageBytes: 1 << 20,
  maxPeers: 64,
  messagesPerSecond: 1_000,
  bytesPerSecond: 1 << 24,
  authTimeoutMs: 5_000,
  idleTimeoutSeconds: 60,
};

/** A relay that checks no proof: it greets each socket as `address` and, while `answering`, answers forwards. */
const fakeRelay = (address: RelayAddress) => {
  const state = { dials: 0, probes: 0, answering: true };
  const waiters: Array<() => void> = [];

  const notify = () => {
    for (const wake of waiters.splice(0)) wake();
  };

  const waitUntil = async (holds: () => boolean) => {
    while (!holds()) {
      await new Promise<void>((resolve) => waiters.push(resolve));
    }
  };

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request, upgrading) =>
      upgrading.upgrade(request) ? undefined : new Response(null, { status: 400 }),
    websocket: {
      open: (ws) => {
        state.dials++;
        notify();
        const nonce = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
        ws.send(encodeControl({ t: "challenge", v: 1, nonce, limits: LIMITS }));
      },
      message: (ws, message) => {
        if (Predicate.isString(message)) {
          ws.send(encodeControl({ t: "ready", address }));

          return;
        }

        // Only probes travel here, each to the device's own address.
        if (Option.isNone(decodeDataFrame(new Uint8Array(message)))) return;
        state.probes++;
        notify();

        if (state.answering) ws.send(encodeControl({ t: "unreachable", peer: address }));
      },
    },
  });

  return {
    state,
    waitDials: (count: number) => waitUntil(() => state.dials >= count),
    waitProbes: (count: number) => waitUntil(() => state.probes >= count),
    url: `ws://127.0.0.1:${server.port}`,
    stop: () => server.stop(true),
  };
};

interface ScheduledTimer {
  readonly fire: () => void;
  readonly ms: number;
  cancelled: boolean;
}

const manualSchedule = () => {
  const pending: Array<ScheduledTimer> = [];
  const waiters: Array<() => void> = [];

  const notify = () => {
    for (const wake of waiters.splice(0)) wake();
  };

  const schedule: RelaySocketSchedule = (fn, ms) => {
    const entry: ScheduledTimer = {
      ms,
      cancelled: false,
      fire: () => {
        if (!entry.cancelled) fn();
      },
    };

    pending.push(entry);
    notify();

    return {
      cancel: () => {
        entry.cancelled = true;
      },
    };
  };

  const nextTimer = async (): Promise<ScheduledTimer> => {
    while (pending.length === 0) {
      await new Promise<void>((resolve) => waiters.push(resolve));
    }

    return pending.shift()!;
  };

  return { schedule, nextTimer };
};

const waitUntilChanged = async (socket: RelaySocket, holds: () => boolean) => {
  while (!holds()) {
    await socket.changed();
  }
};

const cleanups: Array<() => void> = [];

afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

/** A ready socket with a session listening for a Host, and what that session lost. */
const setup = async () => {
  const identity = generateRelayIdentity();
  const relay = fakeRelay(await relayAddress(identity.publicKey));
  const timers = manualSchedule();

  const socket = new RelaySocket({
    url: relay.url,
    identity,
    reconnect: true,
    backoff: () => 0,
    scheduleProbe: timers.schedule,
  });

  cleanups.push(() => socket.stop(), relay.stop);
  socket.start();
  await waitUntilChanged(socket, () => socket.isReady);

  const lost: Array<string> = [];
  const host = await relayAddress(generateRelayIdentity().publicKey);
  socket.listen(host, { record: () => undefined, lost: (reason) => lost.push(reason) });

  return { relay, socket, lost, timers };
};

describe("a relay socket a session found quiet", () => {
  test("is kept, with the sessions on it, when the relay answers its probe", async () => {
    const { relay, socket, lost, timers } = await setup();
    const before = socket.heardMark;

    socket.suspect("the relay stopped answering");
    const firstTimer = await timers.nextTimer();
    expect(firstTimer.ms).toBe(PROBE_TIMEOUT_MS);
    await relay.waitProbes(1);
    await waitUntilChanged(socket, () => socket.heardSince(before));

    // Once the first probe's wait ends after an answer, the socket stays up and accepts another probe.
    firstTimer.fire();
    socket.suspect("the relay stopped answering");
    await relay.waitProbes(2);

    expect(lost).toEqual([]);
    expect(relay.state.dials).toBe(1);
    expect(socket.isReady).toBe(true);
  });

  test("is redialled, ending the sessions on it, when the relay answers nothing", async () => {
    const { relay, socket, lost, timers } = await setup();
    relay.state.answering = false;

    socket.suspect("the relay stopped answering");
    const timer = await timers.nextTimer();
    await relay.waitProbes(1);
    timer.fire();
    await relay.waitDials(2);

    expect(lost).toEqual(["the relay stopped answering"]);
  });
});

describe("a relay socket's listeners", () => {
  test("keep a newer listener for the same peer when an old unlisten runs twice", async () => {
    const { relay, socket, timers } = await setup();
    const peer = await relayAddress(generateRelayIdentity().publicKey);
    const lost: Array<string> = [];

    const unlistenOld = socket.listen(peer, { record: () => undefined, lost: () => undefined });
    unlistenOld();
    socket.listen(peer, { record: () => undefined, lost: (reason) => lost.push(reason) });
    unlistenOld();

    relay.state.answering = false;
    socket.suspect("the relay stopped answering");
    const timer = await timers.nextTimer();
    await relay.waitProbes(1);
    timer.fire();
    await relay.waitDials(2);

    expect(lost).toEqual(["the relay stopped answering"]);
  });
});

test("the socket dials the canonical relay address (V-543)", async () => {
  const identity = generateRelayIdentity();
  const relay = fakeRelay(await relayAddress(identity.publicKey));
  cleanups.push(relay.stop);
  const opened: Array<string | URL> = [];
  const NativeWebSocket = WebSocket;
  globalThis.WebSocket = class extends NativeWebSocket {
    constructor(url: string | URL) {
      opened.push(url);
      super(url);
    }
  };

  const socket = new RelaySocket({
    url: `${relay.url.toUpperCase()}/one/../v1`,
    identity,
    reconnect: false,
  });

  try {
    socket.start();
    await waitUntilChanged(socket, () => socket.isReady);
    expect(opened).toEqual([`${relay.url}/v1`]);
  } finally {
    socket.stop();
    globalThis.WebSocket = NativeWebSocket;
  }
});
