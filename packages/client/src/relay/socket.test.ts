import { afterEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import {
  decodeDataFrame,
  encodeControl,
  type RelayAddress,
  relayAddress,
  toBase64Url,
} from "@polaris/protocol/relay";
import { generateRelayIdentity, generateStaticKeyPair } from "@polaris/protocol/relay/party";
import { Option, Predicate } from "effect";
import { OVERSLEPT_MS } from "../suspension.ts";
import { openSession } from "./session.ts";
import {
  PROBE_TIMEOUT_MS,
  RelaySocket,
  type RelaySocketSchedule,
  STALE_DIAL_MS,
  STANDBY_AFTER_MS,
} from "./socket.ts";

const LIMITS = {
  maxMessageBytes: 1 << 20,
  maxPeers: 64,
  messagesPerSecond: 1_000,
  bytesPerSecond: 1 << 24,
  authTimeoutMs: 5_000,
  idleTimeoutSeconds: 60,
};

/**
 * A relay that checks no proof: while `greeting` it challenges each new socket and welcomes it as
 * `address`; while `answering` it answers probes. Hosts behind it never answer.
 */
const fakeRelay = (address: RelayAddress) => {
  const state = { dials: 0, proofs: 0, probes: 0, closes: 0, answering: true, greeting: true };
  const sockets: Array<Bun.ServerWebSocket<undefined>> = [];
  const waiters: Array<() => void> = [];

  const notify = () => {
    for (const wake of waiters.splice(0)) wake();
  };

  const waitUntil = async (holds: () => boolean) => {
    while (!holds()) {
      await new Promise<void>((resolve) => waiters.push(resolve));
    }
  };

  const greet = (ws: Bun.ServerWebSocket<undefined>) => {
    const nonce = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
    ws.send(encodeControl({ t: "challenge", v: 1, nonce, limits: LIMITS }));
  };

  const answer = (ws: Bun.ServerWebSocket<undefined>) =>
    ws.send(encodeControl({ t: "unreachable", peer: address }));

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request, upgrading) =>
      upgrading.upgrade(request) ? undefined : new Response(null, { status: 400 }),
    websocket: {
      open: (ws) => {
        state.dials++;
        sockets.push(ws);

        if (state.greeting) greet(ws);
        notify();
      },
      message: (ws, message) => {
        if (Predicate.isString(message)) {
          state.proofs++;
          ws.send(encodeControl({ t: "ready", address }));

          return;
        }

        // A probe is a forward to the device's own address; the rest is for a Host.
        if (Option.getOrNull(decodeDataFrame(new Uint8Array(message)))?.peer !== address) return;
        state.probes++;
        notify();

        if (state.answering) answer(ws);
      },
      close: () => {
        state.closes++;
        notify();
      },
    },
  });

  return {
    state,
    sockets,
    greet,
    answer,
    waitCloses: (count: number) => waitUntil(() => state.closes >= count),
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

afterEach(() => {
  setSystemTime();
  cleanups.splice(0).forEach((cleanup) => cleanup());
});

/** Every WebSocket dialled from now on, oldest first. */
const recordDials = () => {
  const dialled: Array<WebSocket> = [];
  const Real = globalThis.WebSocket;

  globalThis.WebSocket = class extends Real {
    constructor(url: string | URL) {
      super(url);
      dialled.push(this);
    }
  };
  cleanups.push(() => {
    globalThis.WebSocket = Real;
  });

  return dialled;
};

/** A ready socket with a session listening for a Host, and what that session lost. */
const setup = async (backoff: (attempt: number) => number = () => 0) => {
  const identity = generateRelayIdentity();
  const relay = fakeRelay(await relayAddress(identity.publicKey));
  const timers = manualSchedule();

  const socket = new RelaySocket({
    url: relay.url,
    identity,
    reconnect: true,
    backoff,
    scheduleProbe: timers.schedule,
  });

  cleanups.push(() => socket.stop(), relay.stop);
  socket.start();
  await waitUntilChanged(socket, () => socket.isReady);

  const lost: Array<string> = [];
  const host = await relayAddress(generateRelayIdentity().publicKey);
  socket.listen(host, { record: () => undefined, lost: (reason) => lost.push(reason) });

  return { relay, socket, lost, timers, host };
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

describe("a relay socket whose app is suspended with a probe unanswered", () => {
  test("keeps its sessions when the answer is read only after the overdue waits end", async () => {
    const { relay, socket, lost, timers } = await setup();
    const before = socket.heardMark;
    relay.state.answering = false;
    setSystemTime(Date.now());

    socket.cameToFront();
    const [probe, standby] = [await timers.nextTimer(), await timers.nextTimer()];
    await relay.waitProbes(1);
    setSystemTime(Date.now() + PROBE_TIMEOUT_MS + OVERSLEPT_MS);
    standby.fire();
    probe.fire();
    relay.answer(relay.sockets[0]!);
    await waitUntilChanged(socket, () => socket.heardSince(before));

    expect(lost).toEqual([]);
    expect(relay.state.dials).toBe(1);
  });

  test("is still given up when nothing answers once the app runs again", async () => {
    const { relay, socket, lost, timers } = await setup();
    relay.state.answering = false;
    setSystemTime(Date.now());

    socket.suspect("the relay stopped answering");
    const slept = await timers.nextTimer();
    setSystemTime(Date.now() + PROBE_TIMEOUT_MS + OVERSLEPT_MS);
    slept.fire();
    const awake = await timers.nextTimer();
    expect(awake.ms).toBe(PROBE_TIMEOUT_MS);
    awake.fire();

    expect(lost).toEqual(["the relay stopped answering"]);
  });
});

/** Runs the wait before the stand-by out; the probe's own, longer wait comes first. */
const standbyDue = async (timers: ReturnType<typeof manualSchedule>) => {
  const probe = await timers.nextTimer();
  const standby = await timers.nextTimer();
  expect([probe.ms, standby.ms]).toEqual([PROBE_TIMEOUT_MS, STANDBY_AFTER_MS]);
  standby.fire();

  return { probe, standby };
};

describe("a relay socket when the app comes back to the front", () => {
  test("that is alive is kept, with its sessions, and dials nothing however often it happens", async () => {
    const { relay, socket, lost, timers } = await setup();

    for (let flip = 1; flip <= 5; flip++) {
      const before = socket.heardMark;
      // Three Hosts on one relay ask one question.

      for (let host = 0; host < 3; host++) socket.cameToFront();
      await relay.waitProbes(flip);
      await waitUntilChanged(socket, () => socket.heardSince(before));
      // Both waits were called off by the answer: running them out does nothing.
      const { probe } = await standbyDue(timers);
      probe.fire();
    }

    expect(relay.state).toMatchObject({ dials: 1, probes: 5 });
    expect(lost).toEqual([]);
    expect(socket.isReady).toBe(true);
  });

  test("that died silently gives way to one stand-by, without waiting out the probe", async () => {
    const { relay, socket, lost, timers } = await setup();
    relay.state.answering = false;

    for (let host = 0; host < 3; host++) socket.cameToFront();
    await standbyDue(timers);
    await relay.waitDials(2);
    // Coming to the front again while the stand-by dials starts no other.
    socket.cameToFront();
    await waitUntilChanged(socket, () => !socket.isReady);
    await waitUntilChanged(socket, () => socket.isReady);

    expect(lost).toEqual(["the relay stopped answering"]);
    expect(relay.state).toMatchObject({ dials: 2, proofs: 2, probes: 1 });
  });

  test("that is only slow is kept, and the stand-by never proves the device's key", async () => {
    const { relay, socket, lost, timers } = await setup();
    relay.state.answering = false;
    relay.state.greeting = false;

    socket.cameToFront();
    await relay.waitProbes(1);
    const { probe } = await standbyDue(timers);
    await relay.waitDials(2);
    relay.answer(relay.sockets[0]!);
    await relay.waitCloses(1);
    probe.fire();

    // Proving the key twice would make the relay close the older, live socket.
    expect(relay.state).toMatchObject({ dials: 2, proofs: 1 });
    expect(lost).toEqual([]);
    expect(socket.isReady).toBe(true);
  });

  test("that still brings records is kept, though its probe's answer is queued behind them", async () => {
    const { relay, socket, lost, timers, host } = await setup();
    relay.state.answering = false;
    relay.state.greeting = false;

    socket.cameToFront();
    await standbyDue(timers);
    await relay.waitDials(2);
    const before = socket.heardMark;
    relay.sockets[0]!.send(encodeControl({ t: "presence", peer: host, online: true }));
    await waitUntilChanged(socket, () => socket.heardSince(before));
    relay.greet(relay.sockets[1]!);
    await relay.waitCloses(1);

    expect(relay.state).toMatchObject({ dials: 2, proofs: 1 });
    expect(lost).toEqual([]);
    expect(socket.isReady).toBe(true);
  });

  /** Coming to the front, the socket reads what was buffered before the suspension at once. */
  const readsBuffered = async ({
    relay,
    socket,
    timers,
    host,
  }: Awaited<ReturnType<typeof setup>>) => {
    relay.state.answering = false;
    relay.state.greeting = false;
    const before = socket.heardMark;

    socket.cameToFront();
    relay.sockets[0]!.send(encodeControl({ t: "presence", peer: host, online: true }));
    await waitUntilChanged(socket, () => socket.heardSince(before));
    const { probe } = await standbyDue(timers);
    await relay.waitDials(2);

    return probe;
  };

  test("that died is given up at the probe's end, though it read records from before", async () => {
    const opened = await setup();
    const probe = await readsBuffered(opened);

    probe.fire();

    expect(opened.lost).toEqual(["the relay stopped answering"]);
    // The stand-by under way goes on as the socket.
    opened.relay.greet(opened.relay.sockets[1]!);
    await waitUntilChanged(opened.socket, () => opened.socket.isReady);
    expect(opened.relay.state).toMatchObject({ dials: 2, proofs: 2 });
  });

  test("that died is given up at the probe's end, though its stand-by failed too", async () => {
    const dialled = recordDials();
    const opened = await setup();
    const probe = await readsBuffered(opened);
    const closed = Promise.withResolvers<void>();

    // Added after the socket's own handler, so by then it knows.
    dialled[1]!.addEventListener("close", () => closed.resolve());
    opened.relay.sockets[1]!.close();
    await closed.promise;
    probe.fire();

    expect(opened.lost).toEqual(["the relay stopped answering"]);
  });

  test("that is healthy but slow is kept, though it read records from before", async () => {
    const opened = await setup();
    const probe = await readsBuffered(opened);

    opened.relay.answer(opened.relay.sockets[0]!);
    await opened.relay.waitCloses(1);
    probe.fire();

    expect(opened.lost).toEqual([]);
    expect(opened.relay.state).toMatchObject({ dials: 2, proofs: 1 });
    expect(opened.socket.isReady).toBe(true);
  });

  test("proves no key on the stand-by when hearing of the drop makes a session stop it", async () => {
    const { relay, socket, timers, host } = await setup();
    const stopped = Promise.withResolvers<void>();
    relay.state.answering = false;
    socket.listen(host, {
      record: () => undefined,
      lost: () => {
        socket.stop();
        stopped.resolve();
      },
    });
    const sent = spyOn(WebSocket.prototype, "send");
    cleanups.push(() => sent.mockRestore());

    socket.cameToFront();
    await standbyDue(timers);
    await stopped.promise;
    // Greeting the stand-by ends in the same task as the drop.
    await Promise.resolve();

    expect(sent.mock.calls.filter(([data]) => Predicate.isString(data))).toEqual([]);
  });

  test("whose stand-by hangs since before the suspension gets another", async () => {
    const { relay, socket, timers } = await setup();
    relay.state.answering = false;
    relay.state.greeting = false;

    socket.cameToFront();
    await standbyDue(timers);
    await relay.waitDials(2);
    setSystemTime(Date.now() + STALE_DIAL_MS);
    relay.state.greeting = true;
    socket.cameToFront();
    await waitUntilChanged(socket, () => !socket.isReady);
    await waitUntilChanged(socket, () => socket.isReady);

    expect(relay.state).toMatchObject({ dials: 3, proofs: 2 });
  });

  test("that closes while it is being checked is redialled without a backoff", async () => {
    // A backoff outlasts the test.
    const { relay, socket } = await setup(() => 3_600_000);
    relay.state.answering = false;

    socket.cameToFront();
    await relay.waitProbes(1);
    relay.sockets[0]!.close();
    await waitUntilChanged(socket, () => !socket.isReady);
    await waitUntilChanged(socket, () => socket.isReady);

    expect(relay.state.dials).toBe(2);
  });

  test("that is waiting out a backoff dials at once, and the backoff starts over", async () => {
    const attempts: Array<number> = [];

    const { relay, socket } = await setup((attempt) => {
      attempts.push(attempt);

      // The third wait outlasts the test: only coming to the front ends it.
      return attempts.length === 3 ? 3_600_000 : 0;
    });

    relay.state.greeting = false;
    relay.sockets[0]!.close();
    await relay.waitDials(2);
    relay.sockets[1]!.close();
    await relay.waitDials(3);
    relay.sockets[2]!.close();

    while (attempts.length < 3) await socket.changed();

    socket.cameToFront();
    await relay.waitDials(4);
    relay.sockets[3]!.close();
    await relay.waitDials(5);

    expect(attempts).toEqual([0, 1, 2, 0]);
  });

  test("that is just dialling goes on with that dial", async () => {
    const { relay, socket } = await setup();
    relay.state.greeting = false;
    relay.sockets[0]!.close();
    await relay.waitDials(2);

    socket.cameToFront();
    socket.cameToFront();
    relay.greet(relay.sockets[1]!);
    await waitUntilChanged(socket, () => socket.isReady);

    expect(relay.state.dials).toBe(2);
  });

  test("whose dial hangs since before the suspension dials anew, once", async () => {
    const { relay, socket } = await setup();
    relay.state.greeting = false;
    relay.sockets[0]!.close();
    await relay.waitDials(2);

    setSystemTime(Date.now() + STALE_DIAL_MS);
    relay.state.greeting = true;
    socket.cameToFront();
    socket.cameToFront();
    await waitUntilChanged(socket, () => socket.isReady);

    expect(relay.state.dials).toBe(3);
  });

  test("a Host refusing one Account's handshake never ends another Account's session (ADR 0118)", async () => {
    const { relay, socket, lost, host } = await setup();
    const noise = generateStaticKeyPair();
    const peer = { address: host, noiseKey: noise.publicKey };
    relay.sockets[0]!.send(encodeControl({ t: "presence", peer: host, online: true }));

    const refused = openSession(socket, peer, generateStaticKeyPair(), undefined, 50).then(
      () => "opened",
      (error: Error) => error.message
    );

    socket.cameToFront();
    expect(await refused).toBe("the Host did not answer the handshake");
    socket.cameToFront();
    await relay.waitProbes(2);

    expect(lost).toEqual([]);
    expect(relay.state.dials).toBe(1);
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
