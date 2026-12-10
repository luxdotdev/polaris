import { assert, choice, host, knownBug, test, type Choice } from "@anomaly/tear/mbt";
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
import { openSession, type RelayPeer } from "./session.ts";
import { type PeerListener, RelaySocket } from "./socket.ts";

const LIMITS = {
  maxMessageBytes: 1 << 20,
  maxPeers: 64,
  messagesPerSecond: 10,
  bytesPerSecond: 64 * 1024,
  authTimeoutMs: 5_000,
  idleTimeoutSeconds: 60,
};

const NONCE = toBase64Url(new Uint8Array(32).fill(7));

const PROBE_TIMEOUT_MS = 120;

const HIGH_BUFFER = 2 * 1024 * 1024;

type Act =
  | { readonly op: "handshake" }
  | { readonly op: "listen" }
  | { readonly op: "unlisten" }
  | { readonly op: "deliver" }
  | { readonly op: "unreachable" }
  | { readonly op: "drop" }
  | { readonly op: "backpressure"; readonly on: boolean }
  | { readonly op: "suspect" }
  | { readonly op: "answer-probe" }
  | { readonly op: "advance"; readonly ms: number };

interface Snap {
  readonly ready: boolean;
  readonly hasSocket: boolean;
  readonly backpressure: boolean;
  readonly liveListeners: number;
  readonly missedRecords: number;
  readonly maxUnlistenCalls: number;
  readonly probesInFlight: number;
  readonly maxProbesInFlight: number;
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

  readyState = FakeWebSocket.OPEN;
  binaryType = "arraybuffer";
  bufferedAmount = 0;
  onmessage: ((event: { data: string | ArrayBuffer }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;

  constructor(
    readonly url: string,
    private readonly onSend: (ws: FakeWebSocket, data: string | Uint8Array) => void,
    private readonly onClose: (ws: FakeWebSocket) => void
  ) {}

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
    if (this.readyState !== FakeWebSocket.OPEN) return;
    this.onmessage?.({ data });
  }
}

interface RelayState {
  activeWs: FakeWebSocket | null;
  backpressure: boolean;
  readonly listeners: Array<ListenerRecord>;
  maxUnlistenCalls: number;
  probeDeadlines: Array<number>;
  maxProbesInFlight: number;
  deliveredSeq: number;
  pendingHandshakes: number;
}

interface RelayHarness extends RelayState {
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
    activeWs: null,
    backpressure: false,
    listeners: [],
    maxUnlistenCalls: 0,
    probeDeadlines: [],
    maxProbesInFlight: 0,
    deliveredSeq: 0,
    pendingHandshakes: 0,
  };

  const handleSend = (ws: FakeWebSocket, data: string | Uint8Array) => {
    if (Predicate.isString(data)) {
      ws.receive(encodeControl({ t: "ready", address: deviceAddress }));
      ws.receive(encodeControl({ t: "presence", peer: hostPeer.address, online: true }));

      return;
    }

    const frame = Option.getOrNull(decodeDataFrame(data));

    if (frame !== null && frame.peer === deviceAddress) {
      const now = Date.now();
      state.probeDeadlines = state.probeDeadlines.filter((due) => due > now);
      state.probeDeadlines.push(now + PROBE_TIMEOUT_MS);

      if (state.probeDeadlines.length > state.maxProbesInFlight)
        state.maxProbesInFlight = state.probeDeadlines.length;
    }
  };

  const handleClose = (ws: FakeWebSocket) => {
    if (state.activeWs === ws) {
      state.activeWs = null;
      state.probeDeadlines = [];
    }
  };

  class TrialWebSocket extends FakeWebSocket {
    constructor(url: string) {
      super(url, handleSend, handleClose);
      state.activeWs = this;
      this.bufferedAmount = state.backpressure ? HIGH_BUFFER : 0;
      queueMicrotask(() => {
        this.receive(encodeControl({ t: "challenge", v: 1, nonce: NONCE, limits: LIMITS }));
      });
    }
  }

  Object.defineProperty(globalThis, "WebSocket", {
    value: TrialWebSocket,
    configurable: true,
    writable: true,
  });

  const socket = new RelaySocket({
    url: "ws://fake.relay.test",
    identity: device,
    reconnect: true,
    backoff: () => 40,
    probeTimeoutMs: PROBE_TIMEOUT_MS,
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
    get activeWs() {
      return state.activeWs;
    },
    set activeWs(ws) {
      state.activeWs = ws;
    },
    get backpressure() {
      return state.backpressure;
    },
    set backpressure(on) {
      state.backpressure = on;
    },
    listeners: state.listeners,
    get maxUnlistenCalls() {
      return state.maxUnlistenCalls;
    },
    set maxUnlistenCalls(n) {
      state.maxUnlistenCalls = n;
    },
    get probeDeadlines() {
      return state.probeDeadlines;
    },
    set probeDeadlines(d) {
      state.probeDeadlines = d;
    },
    get maxProbesInFlight() {
      return state.maxProbesInFlight;
    },
    set maxProbesInFlight(n) {
      state.maxProbesInFlight = n;
    },
    get deliveredSeq() {
      return state.deliveredSeq;
    },
    set deliveredSeq(n) {
      state.deliveredSeq = n;
    },
    get pendingHandshakes() {
      return state.pendingHandshakes;
    },
    set pendingHandshakes(n) {
      state.pendingHandshakes = n;
    },
  };

  socket.start();
  await Promise.resolve();

  return harness;
};

const snapshotOf = (h: RelayHarness): Snap => {
  let missedRecords = 0;

  for (const listener of h.listeners)
    if (listener.received < listener.expected)
      missedRecords += listener.expected - listener.received;

  const now = Date.now();
  const probesInFlight = h.probeDeadlines.filter((due) => due > now).length;

  return {
    ready: h.socket.isReady,
    hasSocket: h.activeWs !== null,
    backpressure: h.backpressure,
    liveListeners: h.listeners.length,
    missedRecords,
    maxUnlistenCalls: h.maxUnlistenCalls,
    probesInFlight,
    maxProbesInFlight: h.maxProbesInFlight,
  };
};

const perform = async (
  h: RelayHarness,
  a: Act,
  clock?: { advanceMs(ms: number): Promise<void> }
): Promise<Snap> => {
  switch (a.op) {
    case "handshake": {
      h.pendingHandshakes++;
      void openSession(h.socket, h.hostPeer, h.clientNoise, undefined, 100)
        .catch(() => undefined)
        .finally(() => {
          h.pendingHandshakes--;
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
      h.listeners.push(rec);
      break;
    }

    case "unlisten": {
      const rec = h.listeners.pop();
      rec?.unlisten();
      break;
    }

    case "deliver": {
      if (h.activeWs !== null && h.socket.isReady) {
        h.deliveredSeq++;
        const payload = new Uint8Array([h.deliveredSeq & 0xff]);
        const frame = encodeDataFrame(RelayOp.Forward, h.hostPeer.address, payload);

        for (const listener of h.listeners) listener.expected++;
        const copy = new ArrayBuffer(frame.byteLength);
        new Uint8Array(copy).set(frame);
        h.activeWs.receive(copy);
      }

      break;
    }

    case "unreachable": {
      h.activeWs?.receive(encodeControl({ t: "unreachable", peer: h.hostPeer.address }));
      break;
    }

    case "drop": {
      h.activeWs?.close(1006, "dropped");
      break;
    }

    case "backpressure": {
      h.backpressure = a.on;

      if (h.activeWs !== null) h.activeWs.bufferedAmount = a.on ? HIGH_BUFFER : 0;
      break;
    }

    case "suspect": {
      h.socket.suspect("silent");
      break;
    }

    case "answer-probe": {
      if (h.activeWs !== null && h.probeDeadlines.length > 0) {
        h.probeDeadlines = [];
        h.activeWs.receive(encodeControl({ t: "unreachable", peer: h.deviceAddress }));
      }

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
      choice<Act>({ op: "advance", ms: 60 }, 2),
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

    if (s.probesInFlight > 0) list.push(choice<Act>({ op: "answer-probe" }, 2));

    return list;
  },
  act(w, a) {
    w.hosts.relay.send(a);
  },
  check(w) {
    const s = w.snapshots.relay;
    assert(
      s.maxProbesInFlight <= 1,
      "at-most-one-probe-in-flight",
      `${s.maxProbesInFlight} probes in flight`
    );

    if (s.maxUnlistenCalls > 1)
      knownBug("relay-handshake-double-settle-evicts-listener", { issue: "ENG-1441" });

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
