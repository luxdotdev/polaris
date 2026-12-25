import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt";
import {
  decodeDataFrame,
  encodeControl,
  encodeDataFrame,
  type RelayAddress,
  RelayOp,
  relayAddress,
  toBase64Url,
} from "@polaris/protocol/relay";
import {
  generateRelayIdentity,
  generateStaticKeyPair,
  type RelayIdentity,
  type StaticKeyPair,
} from "@polaris/protocol/relay/party";
import { Option, Predicate } from "effect";
import { OVERSLEPT_MS } from "../suspension.ts";
import { openSession, type RelayPeer } from "./session.ts";
import { type PeerListener, RelaySocket, STALE_DIAL_MS, STANDBY_AFTER_MS } from "./socket.ts";

const LIMITS = {
  maxMessageBytes: 1 << 20,
  maxPeers: 64,
  messagesPerSecond: 10,
  bytesPerSecond: 64 * 1024,
  authTimeoutMs: 5_000,
  idleTimeoutSeconds: 60,
};

const NONCE = toBase64Url(new Uint8Array(32).fill(7));

const PROBE_TIMEOUT_MS = 600;

const HIGH_BUFFER = 2 * 1024 * 1024;

/** The relay's answer to anything it is sent. */
const ROUND_TRIP_MS = 30;

/** From dialling a socket to the relay's challenge on it. */
const DIAL_MS = 90;

const BACKOFF_MS = 5_000;

/** Once the app is at the front, the longest the relay takes to be ready again. */
const READY_WITHIN_MS = STANDBY_AFTER_MS + DIAL_MS + ROUND_TRIP_MS;

type Act =
  | { readonly op: "handshake" }
  | { readonly op: "listen" }
  | { readonly op: "unlisten" }
  | { readonly op: "deliver" }
  | { readonly op: "unreachable" }
  | { readonly op: "drop" }
  | { readonly op: "die" }
  /** `buffered`: a record that arrived before the suspension is read first, even off a dead path. */
  | { readonly op: "front"; readonly buffered: boolean }
  | { readonly op: "sleep" }
  | { readonly op: "backpressure"; readonly on: boolean }
  | { readonly op: "suspect" }
  | { readonly op: "advance"; readonly ms: number };

interface Snap {
  readonly ready: boolean;
  /** The socket the relay knows this device by is up, whether or not its path died. */
  readonly hasSocket: boolean;
  readonly backpressure: boolean;
  readonly liveListeners: number;
  readonly missedRecords: number;
  readonly maxUnlistenCalls: number;
  readonly maxProbesInFlight: number;
  /** Live sockets the Client or its own newer socket ended. */
  readonly healthyEnded: number;
  /** Sockets dialled while a live one was up. */
  readonly needlessDials: number;
  readonly dialling: number;
  /** At the front, and past the time the relay had to be ready by. */
  readonly late: boolean;
  /** Still ready on a socket that was dead when the app came to the front, past the probe's wait. */
  readonly deadKept: boolean;
}

interface ListenerRecord {
  unlisten: () => void;
  expected: number;
  received: number;
}

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;

  readyState = FakeWebSocket.CONNECTING;
  binaryType = "arraybuffer";
  bufferedAmount = 0;
  onmessage: ((event: { data: string | ArrayBuffer }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;

  /** Its path died without a close: nothing gets through either way. */
  dead = false;
  /** The device proved its key on it. */
  proven = false;
  /** The relay ended it. */
  dropped = false;
  readonly dialledAt = Date.now();
  /** Probes sent on it and not answered. */
  probes = 0;

  constructor(
    readonly url: string,
    private readonly onSend: (ws: FakeWebSocket, data: string | Uint8Array) => void,
    private readonly onClose: (ws: FakeWebSocket) => void
  ) {}

  get up(): boolean {
    return this.readyState !== FakeWebSocket.CLOSED;
  }

  send(data: string | Uint8Array): void {
    if (this.readyState !== FakeWebSocket.OPEN) return;
    this.onSend(this, data);
  }

  close(code = 1000, reason = ""): void {
    if (this.readyState === FakeWebSocket.CLOSED) return;
    this.readyState = FakeWebSocket.CLOSED;
    this.onClose(this);
    this.onclose?.({ code, reason });
  }

  receive(data: string | ArrayBuffer): void {
    if (this.readyState !== FakeWebSocket.OPEN || this.dead) return;
    this.onmessage?.({ data });
  }
}

/** While the app is suspended, its waits end and messages arrive only once it wakes. */
interface Sleep {
  readonly due: Array<() => void>;
  readonly unread: Array<() => void>;
}

interface RelayState {
  /** Null while the app runs. */
  asleep: Sleep | null;
  activeWs: FakeWebSocket | null;
  backpressure: boolean;
  readonly listeners: Array<ListenerRecord>;
  maxUnlistenCalls: number;
  readonly sockets: Array<FakeWebSocket>;
  maxProbesInFlight: number;
  healthyEnded: number;
  needlessDials: number;
  /** When the relay must be ready by, since the app came to the front; null when nothing is due. */
  readyBy: number | null;
  /** The socket that was dead as the front last probed it, and when it must be given up by. */
  condemned: { readonly ws: FakeWebSocket; readonly by: number } | null;
  deliveredSeq: number;
  pendingHandshakes: number;
}

interface RelayHarness {
  readonly state: RelayState;
  readonly socket: RelaySocket;
  readonly hostPeer: RelayPeer;
  readonly clientNoise: StaticKeyPair;
  readonly deviceAddress: RelayAddress;
  readonly restoreWebSocket: () => void;
}

const makeIdentityPair = async (): Promise<{
  device: RelayIdentity;
  deviceAddress: RelayAddress;
  hostPeer: RelayPeer;
  clientNoise: StaticKeyPair;
}> => {
  const device = generateRelayIdentity();
  const hostIdentity = generateRelayIdentity();
  const hostNoise = generateStaticKeyPair();
  const clientNoise = generateStaticKeyPair();

  return {
    device,
    deviceAddress: await relayAddress(device.publicKey),
    hostPeer: {
      address: await relayAddress(hostIdentity.publicKey),
      noiseKey: hostNoise.publicKey,
    },
    clientNoise,
  };
};

const createHarness = async (): Promise<RelayHarness> => {
  const { device, deviceAddress, hostPeer, clientNoise } = await makeIdentityPair();
  const OriginalWebSocket = globalThis.WebSocket;

  const state: RelayState = {
    asleep: null,
    activeWs: null,
    backpressure: false,
    listeners: [],
    maxUnlistenCalls: 0,
    sockets: [],
    maxProbesInFlight: 0,
    healthyEnded: 0,
    needlessDials: 0,
    readyBy: null,
    condemned: null,
    deliveredSeq: 0,
    pendingHandshakes: 0,
  };

  /** The relay keeps one socket per key: a newer proof ends the older one (4409). */
  const prove = (ws: FakeWebSocket) => {
    const older = state.activeWs;
    ws.proven = true;
    state.activeWs = ws;

    if (older !== null && !older.dead) older.close(4409, "replaced");
    ws.receive(encodeControl({ t: "ready", address: deviceAddress }));
    ws.receive(encodeControl({ t: "presence", peer: hostPeer.address, online: true }));
  };

  const answerProbe = (ws: FakeWebSocket) => {
    if (ws.dead) return;
    ws.probes--;
    ws.receive(encodeControl({ t: "unreachable", peer: deviceAddress }));
  };

  const handleSend = (ws: FakeWebSocket, data: string | Uint8Array) => {
    if (Predicate.isString(data)) {
      setTimeout(() => {
        if (ws.up && !ws.dead) prove(ws);
      }, ROUND_TRIP_MS);

      return;
    }

    const frame = Option.getOrNull(decodeDataFrame(data));

    // The Host refuses every handshake, in silence.
    if (frame?.peer !== deviceAddress) return;
    ws.probes++;
    state.maxProbesInFlight = Math.max(state.maxProbesInFlight, ws.probes);
    setTimeout(() => answerProbe(ws), ROUND_TRIP_MS);
  };

  const handleClose = (ws: FakeWebSocket) => {
    if (ws.proven && !ws.dead && !ws.dropped) state.healthyEnded++;

    if (state.activeWs === ws) state.activeWs = null;
  };

  class TrialWebSocket extends FakeWebSocket {
    override receive(data: string | ArrayBuffer): void {
      if (state.asleep === null) super.receive(data);
      else state.asleep.unread.push(() => super.receive(data));
    }

    constructor(url: string) {
      super(url, handleSend, handleClose);
      const live = state.activeWs;

      if (live !== null && !live.dead) state.needlessDials++;
      state.sockets.push(this);
      this.bufferedAmount = state.backpressure ? HIGH_BUFFER : 0;
      setTimeout(() => {
        if (!this.up) return;
        this.readyState = FakeWebSocket.OPEN;
        this.receive(encodeControl({ t: "challenge", v: 1, nonce: NONCE, limits: LIMITS }));
      }, DIAL_MS);
    }
  }

  Object.defineProperty(globalThis, "WebSocket", {
    value: TrialWebSocket,
    configurable: true,
    writable: true,
  });

  const socket = new RelaySocket({
    url: "wss://fake.relay.test/v1",
    identity: device,
    reconnect: true,
    backoff: () => BACKOFF_MS,
    probeTimeoutMs: PROBE_TIMEOUT_MS,
    scheduleProbe: (fn, ms) => {
      let cancelled = false;

      const run = () => {
        if (!cancelled) fn();
      };

      const id = setTimeout(() => {
        if (state.asleep === null) run();
        else state.asleep.due.push(run);
      }, ms);

      return {
        cancel: () => {
          cancelled = true;
          clearTimeout(id);
        },
      };
    },
  });

  const origListen = socket.listen.bind(socket);

  socket.listen = (peer: RelayAddress, listener: PeerListener) => {
    const unlisten = origListen(peer, listener);
    let calls = 0;

    return () => {
      calls++;

      if (calls > state.maxUnlistenCalls) state.maxUnlistenCalls = calls;
      unlisten();
    };
  };

  const harness: RelayHarness = {
    state,
    socket,
    hostPeer,
    clientNoise,
    deviceAddress,
    restoreWebSocket: () => {
      Object.defineProperty(globalThis, "WebSocket", {
        value: OriginalWebSocket,
        configurable: true,
        writable: true,
      });
    },
  };

  socket.start();
  await Promise.resolve();

  return harness;
};

const snapshotOf = ({ socket, state }: RelayHarness): Snap => {
  let missedRecords = 0;

  for (const listener of state.listeners)
    if (listener.received < listener.expected)
      missedRecords += listener.expected - listener.received;

  if (socket.isReady && state.activeWs?.dead === false) state.readyBy = null;

  return {
    ready: socket.isReady,
    hasSocket: state.activeWs !== null,
    backpressure: state.backpressure,
    liveListeners: state.listeners.length,
    missedRecords,
    maxUnlistenCalls: state.maxUnlistenCalls,
    maxProbesInFlight: state.maxProbesInFlight,
    healthyEnded: state.healthyEnded,
    needlessDials: state.needlessDials,
    dialling: state.sockets.filter((ws) => ws.up && !ws.proven).length,
    late: state.readyBy !== null && Date.now() > state.readyBy,
    deadKept: state.condemned !== null && state.condemned.ws.up && Date.now() > state.condemned.by,
  };
};

/** The app comes to the front: from then on the relay has `READY_WITHIN_MS` to be ready. */
const comeToFront = ({ socket, state, hostPeer }: RelayHarness, buffered: boolean) => {
  const now = Date.now();
  const ws = state.activeWs;

  const asked = ws?.probes ?? 0;

  // A dial that hangs is only given up once it is old: until then nothing is due.

  const hanging = state.sockets.some(
    (ws) => ws.up && !ws.proven && ws.dead && now - ws.dialledAt < STALE_DIAL_MS
  );

  if (!hanging) state.readyBy ??= now + READY_WITHIN_MS;
  // Each of three Hosts on the relay says so.

  for (let host = 0; host < 3; host++) socket.cameToFront();

  // Without a new probe the app was never away: nothing is buffered, and nothing new is due.
  if (ws === null || ws.probes === asked) return;
  state.condemned = ws.dead ? { ws, by: now + PROBE_TIMEOUT_MS } : null;

  if (buffered)
    ws.onmessage?.({
      data: encodeControl({ t: "presence", peer: hostPeer.address, online: true }),
    });
};

/**
 * A glance at the app, suspended before the relay's answer is there. Waking, the waits that fell
 * due end first, and only then is what arrived read.
 */
const sleep = async (
  { socket, state }: RelayHarness,
  clock?: { advanceMs(ms: number): Promise<void> }
) => {
  if (state.asleep !== null) return;
  const asleep: Sleep = { due: [], unread: [] };

  socket.cameToFront();
  state.asleep = asleep;
  await clock?.advanceMs(PROBE_TIMEOUT_MS + OVERSLEPT_MS);
  state.asleep = null;

  for (const run of [...asleep.due, ...asleep.unread]) run();
  state.readyBy = null;
  state.condemned = null;
};

/** The relay ends the socket, as when it restarts. */
const dropSocket = (state: RelayState) => {
  const ws = state.activeWs;
  state.readyBy = null;

  if (ws === null) return;
  ws.dropped = true;
  ws.close(1006, "dropped");
};

/** The path dies under every socket, and none closes. */
const killSockets = (state: RelayState) => {
  state.readyBy = null;

  for (const ws of state.sockets) if (ws.up) ws.dead = true;
};

const perform = async (
  h: RelayHarness,
  a: Act,
  clock?: { advanceMs(ms: number): Promise<void> }
): Promise<Snap> => {
  switch (a.op) {
    case "handshake": {
      h.state.pendingHandshakes++;
      void openSession(h.socket, h.hostPeer, h.clientNoise, undefined, 100)
        .catch(() => undefined)
        .finally(() => {
          h.state.pendingHandshakes--;
        });
      break;
    }

    case "listen": {
      const rec: ListenerRecord = { unlisten: () => undefined, expected: 0, received: 0 };

      const unlisten = h.socket.listen(h.hostPeer.address, {
        record: () => {
          rec.received++;
        },
        lost: () => undefined,
      });

      rec.unlisten = unlisten;
      h.state.listeners.push(rec);
      break;
    }

    case "unlisten": {
      const rec = h.state.listeners.pop();
      rec?.unlisten();
      break;
    }

    case "deliver": {
      if (h.state.activeWs?.dead === false && h.socket.isReady) {
        h.state.deliveredSeq++;
        const payload = new Uint8Array([h.state.deliveredSeq & 0xff]);
        const frame = encodeDataFrame(RelayOp.Forward, h.hostPeer.address, payload);

        for (const listener of h.state.listeners) listener.expected++;
        const copy = new ArrayBuffer(frame.byteLength);
        new Uint8Array(copy).set(frame);
        h.state.activeWs.receive(copy);
      }

      break;
    }

    case "unreachable": {
      h.state.activeWs?.receive(encodeControl({ t: "unreachable", peer: h.hostPeer.address }));
      break;
    }

    case "drop": {
      dropSocket(h.state);
      break;
    }

    case "die": {
      killSockets(h.state);
      break;
    }

    case "front": {
      comeToFront(h, a.buffered);
      break;
    }

    case "sleep": {
      await sleep(h, clock);
      break;
    }

    case "backpressure": {
      h.state.backpressure = a.on;

      if (h.state.activeWs !== null) h.state.activeWs.bufferedAmount = a.on ? HIGH_BUFFER : 0;
      break;
    }

    case "suspect": {
      h.socket.suspect("silent");
      break;
    }

    case "advance":
      await clock?.advanceMs(a.ms);
      break;
  }

  return snapshotOf(h);
};

const relayHost = host<RelayHarness, Act, Snap, Snap>({
  clock: "virtual",
  open: () => createHarness(),
  act: (h, a, ctx) => perform(h, a, ctx.clock),
  observe: (h) => snapshotOf(h),
  close: (h) => {
    h.socket.stop();
    h.restoreWebSocket();
  },
});

export default test<Act, undefined, { relay: typeof relayHost }>({
  id: "relay-socket-session",
  maxSteps: 14,
  concurrency: 2,
  hosts: { relay: relayHost },
  choices(w): Choice<Act>[] {
    const s = w.snapshots.relay;

    const list: Array<Choice<Act>> = [
      choice<Act>({ op: "handshake" }, 3),
      choice<Act>({ op: "listen" }, 2),
      choice<Act>({ op: "backpressure", on: !s.backpressure }, 2),
      choice<Act>({ op: "advance", ms: 60 }, 3),
      choice<Act>({ op: "advance", ms: READY_WITHIN_MS + 1 }, 4),
      choice<Act>({ op: "advance", ms: STALE_DIAL_MS }, 1),
      choice<Act>({ op: "front", buffered: false }, 3),
      choice<Act>({ op: "front", buffered: true }, 3),
      choice<Act>({ op: "advance", ms: STANDBY_AFTER_MS + 1 }, 2),
      choice<Act>({ op: "sleep" }, 2),
      choice<Act>({ op: "suspect" }, 1),
    ];

    if (s.liveListeners > 0) {
      list.push(choice<Act>({ op: "unlisten" }, 1));

      if (s.ready) list.push(choice<Act>({ op: "deliver" }, 3));
    }

    if (s.hasSocket) {
      list.push(choice<Act>({ op: "unreachable" }, 2));
      list.push(choice<Act>({ op: "drop" }, 2));
    }

    if (s.hasSocket || s.dialling > 0) list.push(choice<Act>({ op: "die" }, 2));

    return list;
  },
  act(w, a) {
    w.hosts.relay.send(a);
  },
  check(w) {
    const s = w.snapshots.relay;
    // One for a session that suspects the socket, one for the app coming to the front.
    assert(
      s.maxProbesInFlight <= 2,
      "probes-do-not-pile-up",
      `${s.maxProbesInFlight} probes in flight`
    );
    // ADR 0118: the Host refuses every handshake, which must not cost the others their sessions.
    assert(
      s.healthyEnded === 0,
      "a-live-socket-is-kept",
      `${s.healthyEnded} live sockets were ended`
    );
    assert(
      s.needlessDials === 0,
      "a-live-socket-gets-no-stand-by",
      `${s.needlessDials} dials beside a live socket`
    );
    assert(s.dialling <= 1, "one-dial-at-a-time", `${s.dialling} dials at once`);
    assert(!s.deadKept, "a-dead-socket-is-given-up", "still on a socket that died before");
    assert(!s.late, "ready-soon-after-coming-to-the-front", "the relay is still not ready");

    assert(
      s.maxUnlistenCalls <= 1,
      "settle-at-most-once",
      `unlisten called ${s.maxUnlistenCalls} times`
    );
    assert(
      s.missedRecords === 0,
      "live-listeners-receive-records",
      `missed ${s.missedRecords} records`
    );
  },
});
