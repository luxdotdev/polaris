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
  acceptHandshake,
  addressOf,
  generateRelayIdentity,
  generateStaticKeyPair,
  readRecord,
  RecordType,
  type StaticKeyPair,
} from "@polaris/protocol/relay/party";
import { Option, Predicate } from "effect";
import { memoryLog } from "../log.ts";
import type { HostLink, LinkTarget } from "./link.ts";
import { type LinkOwnerKey, type LinkPool, linkPool } from "./pool.ts";

const LIMITS = {
  maxMessageBytes: 1 << 20,
  maxPeers: 64,
  messagesPerSecond: 1_000,
  bytesPerSecond: 1 << 24,
  authTimeoutMs: 5_000,
  idleTimeoutSeconds: 60,
};

const IDLE_MS = 100;

const NONCE = toBase64Url(new Uint8Array(32).fill(9));

type LinkEndTrigger = "presence" | "unreachable" | "replaced" | "closed";

type Act =
  | { readonly op: "use"; readonly holdTarget: boolean; readonly holdRun: boolean }
  | { readonly op: "finish-target"; readonly fail: boolean }
  | { readonly op: "finish-handshake" }
  | { readonly op: "finish-run" }
  | { readonly op: "forget" }
  | { readonly op: "close-all" }
  | { readonly op: "link-end"; readonly kind: LinkEndTrigger }
  | { readonly op: "advance"; readonly ms: number }
  | { readonly op: "drain-idle" };

interface Snap {
  readonly poolSize: number;
  readonly openSockets: number;
  readonly pendingTargets: number;
  readonly pendingHandshakes: number;
  readonly activeUses: number;
  readonly activeRuns: number;
  readonly reusedAfterForget: number;
  readonly drained: boolean;
}

interface PendingTarget {
  readonly resolve: (target: LinkTarget) => void;
  readonly reject: (err: Error) => void;
}

interface PendingHandshake {
  readonly ws: FakeWebSocket;
  readonly init: Uint8Array;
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
  onerror: ((event: { message: string }) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  initSeen = false;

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

interface PoolHarness {
  readonly pool: LinkPool;
  readonly owner: LinkOwnerKey;
  readonly target: LinkTarget;
  readonly hostNoise: StaticKeyPair;
  readonly sockets: Set<FakeWebSocket>;
  readonly pendingTargets: Array<PendingTarget>;
  readonly pendingHandshakes: Array<PendingHandshake>;
  readonly pendingRuns: Array<() => void>;
  readonly linkIds: WeakMap<HostLink, number>;
  readonly restore: () => void;
  nextLinkId: number;
  minLinkIdAfterForget: number;
  activeUses: number;
  reusedAfterForget: number;
  drained: boolean;
}

const flushMicrotasks = async () => {
  for (let i = 0; i < 16; i++) await Promise.resolve();
};

const createHarness = async (): Promise<PoolHarness> => {
  const hostIdentity = generateRelayIdentity();
  const hostNoise = generateStaticKeyPair();
  const hostAddress: RelayAddress = await relayAddress(hostIdentity.publicKey);
  const linkKeys = { identity: generateRelayIdentity(), noise: generateStaticKeyPair() };
  const linkAddress = await addressOf(linkKeys.identity);

  const owner: LinkOwnerKey = { personId: "p1", hostId: "h1", linkAddress };

  const target: LinkTarget = {
    relayUrl: "ws://fake.gateway.relay",
    keys: linkKeys,
    hostAddress,
    hostNoiseKey: hostNoise.publicKey,
  };

  const OriginalWebSocket = globalThis.WebSocket;
  const sockets = new Set<FakeWebSocket>();
  const pendingHandshakes: Array<PendingHandshake> = [];

  const handleSend = (ws: FakeWebSocket, data: string | Uint8Array) => {
    if (Predicate.isString(data)) {
      ws.receive(encodeControl({ t: "ready", address: linkAddress }));

      return;
    }

    const frame = Option.getOrNull(decodeDataFrame(data));

    if (frame === null || frame.peer !== hostAddress) return;

    // Only queue the first init (hybrid) per socket; the second init is classic.
    if (ws.initSeen) return;
    const { type } = readRecord(frame.payload);

    if (type !== RecordType.Init) return;
    ws.initSeen = true;
    pendingHandshakes.push({ ws, init: frame.payload });
  };

  const handleClose = (ws: FakeWebSocket) => {
    sockets.delete(ws);

    for (let i = pendingHandshakes.length - 1; i >= 0; i--)
      if (pendingHandshakes[i]!.ws === ws) pendingHandshakes.splice(i, 1);
  };

  class TrialWebSocket extends FakeWebSocket {
    constructor(url: string) {
      super(url, handleSend, handleClose);
      sockets.add(this);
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

  const pool = linkPool({
    log: memoryLog().log,
    seen: () => undefined,
    idleMs: IDLE_MS,
    backoff: () => 20,
  });

  return {
    pool,
    owner,
    target,
    hostNoise,
    sockets,
    pendingTargets: [],
    pendingHandshakes,
    pendingRuns: [],
    linkIds: new WeakMap(),
    restore: () => {
      Object.defineProperty(globalThis, "WebSocket", {
        value: OriginalWebSocket,
        configurable: true,
        writable: true,
      });
    },
    nextLinkId: 1,
    minLinkIdAfterForget: 1,
    activeUses: 0,
    reusedAfterForget: 0,
    drained: false,
  };
};

const snapshotOf = (h: PoolHarness): Snap => ({
  poolSize: h.pool.size,
  openSockets: h.sockets.size,
  pendingTargets: h.pendingTargets.length,
  pendingHandshakes: h.pendingHandshakes.length,
  activeUses: h.activeUses,
  activeRuns: h.pendingRuns.length,
  reusedAfterForget: h.reusedAfterForget,
  drained: h.drained,
});

const deliverHandshakeReply = (h: PoolHarness, next: PendingHandshake) => {
  if (next.ws.readyState !== FakeWebSocket.OPEN) return;
  const { reply } = acceptHandshake(h.hostNoise, next.init, () => true);
  const frame = encodeDataFrame(RelayOp.Forward, h.target.hostAddress, reply);
  const copy = new ArrayBuffer(frame.byteLength);
  new Uint8Array(copy).set(frame);
  next.ws.receive(copy);
};

const runUse = (h: PoolHarness, holdTarget: boolean, holdRun: boolean) => {
  const floor = h.minLinkIdAfterForget;
  h.activeUses++;

  const resolveTarget = holdTarget
    ? () => {
        const d = Promise.withResolvers<LinkTarget>();
        h.pendingTargets.push({ resolve: d.resolve, reject: d.reject });

        return d.promise;
      }
    : async () => h.target;

  void h.pool
    .use(h.owner, resolveTarget, Date.now() + 300, async (link) => {
      let id = h.linkIds.get(link);

      if (id === undefined) {
        id = h.nextLinkId++;
        h.linkIds.set(link, id);
      }

      if (id < floor) h.reusedAfterForget++;

      if (holdRun) {
        const gate = Promise.withResolvers<void>();
        h.pendingRuns.push(gate.resolve);
        await gate.promise;
      }
    })
    .catch(() => undefined)
    .finally(() => {
      h.activeUses--;
    });
};

const triggerLinkEnd = (h: PoolHarness, kind: LinkEndTrigger) => {
  const ws = h.sockets.values().next().value;

  if (ws === undefined) return;

  if (kind === "presence")
    ws.receive(encodeControl({ t: "presence", peer: h.target.hostAddress, online: false }));
  else if (kind === "unreachable")
    ws.receive(encodeControl({ t: "unreachable", peer: h.target.hostAddress }));
  else if (kind === "replaced") ws.close(4409, "replaced");
  else ws.close(1006, "closed");
};

const drainIdle = async (h: PoolHarness, clock?: { advanceMs(ms: number): Promise<void> }) => {
  while (h.pendingTargets.length > 0) h.pendingTargets.shift()?.resolve(h.target);
  await flushMicrotasks();

  while (h.pendingHandshakes.length > 0) deliverHandshakeReply(h, h.pendingHandshakes.shift()!);
  await flushMicrotasks();

  while (h.pendingRuns.length > 0) h.pendingRuns.shift()?.();
  await flushMicrotasks();
  await clock?.advanceMs(IDLE_MS + 10);
  await flushMicrotasks();
  h.drained = true;
};

const perform = async (
  h: PoolHarness,
  a: Act,
  clock?: { advanceMs(ms: number): Promise<void> }
): Promise<Snap> => {
  h.drained = false;

  switch (a.op) {
    case "use":
      runUse(h, a.holdTarget, a.holdRun);
      await flushMicrotasks();
      break;
    case "finish-target": {
      const next = h.pendingTargets.shift();

      if (next !== undefined) {
        if (a.fail) next.reject(new Error("target lookup failed"));
        else next.resolve(h.target);
      }

      await flushMicrotasks();
      break;
    }

    case "finish-handshake": {
      const next = h.pendingHandshakes.shift();

      if (next !== undefined) deliverHandshakeReply(h, next);
      await flushMicrotasks();
      break;
    }

    case "finish-run":
      h.pendingRuns.shift()?.();
      await flushMicrotasks();
      break;
    case "forget":
      h.pool.forget(h.owner.personId, h.owner.hostId);
      h.minLinkIdAfterForget = h.nextLinkId;
      await flushMicrotasks();
      break;
    case "close-all":
      h.pool.closeAll();
      h.minLinkIdAfterForget = h.nextLinkId;
      await flushMicrotasks();
      break;
    case "link-end":
      triggerLinkEnd(h, a.kind);
      await flushMicrotasks();
      break;
    case "advance":
      await clock?.advanceMs(a.ms);
      await flushMicrotasks();
      break;
    case "drain-idle":
      await drainIdle(h, clock);
      break;
  }

  return snapshotOf(h);
};

const poolHost = host<PoolHarness, Act, Snap, Snap>({
  clock: "virtual",
  open: () => createHarness(),
  act: (h, a, ctx) => perform(h, a, ctx.clock),
  observe: (h) => snapshotOf(h),
  close: async (h) => {
    while (h.pendingTargets.length > 0) h.pendingTargets.shift()?.reject(new Error("teardown"));

    while (h.pendingRuns.length > 0) h.pendingRuns.shift()?.();
    h.pool.closeAll();

    for (const ws of Array.from(h.sockets)) ws.close(1000, "teardown");
    await flushMicrotasks();
    h.restore();
  },
});

export default test<Act, undefined, { pool: typeof poolHost }>({
  id: "gateway-link-pool",
  maxSteps: 14,
  concurrency: 3,
  hosts: { pool: poolHost },
  choices(w): Choice<Act>[] {
    const s = w.snapshots.pool;

    const list: Array<Choice<Act>> = [
      choice<Act>({ op: "use", holdTarget: false, holdRun: false }, 3),
      choice<Act>({ op: "use", holdTarget: true, holdRun: false }, 2),
      choice<Act>({ op: "use", holdTarget: false, holdRun: true }, 2),
      choice<Act>({ op: "forget" }, 2),
      choice<Act>({ op: "close-all" }, 1),
      choice<Act>({ op: "advance", ms: 110 }, 2),
      choice<Act>({ op: "advance", ms: 5_100 }, 1),
      choice<Act>({ op: "drain-idle" }, 2),
    ];

    if (s.pendingTargets > 0) {
      list.push(choice<Act>({ op: "finish-target", fail: false }, 3));
      list.push(choice<Act>({ op: "finish-target", fail: true }, 1));
    }

    if (s.pendingHandshakes > 0) list.push(choice<Act>({ op: "finish-handshake" }, 4));

    if (s.activeRuns > 0) list.push(choice<Act>({ op: "finish-run" }, 3));

    if (s.openSockets > 0) {
      list.push(choice<Act>({ op: "link-end", kind: "presence" }, 1));
      list.push(choice<Act>({ op: "link-end", kind: "unreachable" }, 1));
      list.push(choice<Act>({ op: "link-end", kind: "replaced" }, 1));
      list.push(choice<Act>({ op: "link-end", kind: "closed" }, 1));
    }

    return list;
  },
  act(w, a) {
    w.hosts.pool.send(a);
  },
  check(w) {
    const s = w.snapshots.pool;

    assert(
      s.reusedAfterForget === 0,
      "no-reuse-after-forget",
      `reused old link ${s.reusedAfterForget} times after forget`
    );

    if (s.drained && s.activeUses === 0 && s.pendingTargets === 0 && s.pendingHandshakes === 0) {
      assert(
        s.poolSize === 0,
        "size-returns-to-zero",
        `pool.size is ${s.poolSize} after idle drain`
      );
      assert(
        s.openSockets === 0,
        "no-socket-leaks",
        `${s.openSockets} leaked open sockets after idle drain`
      );
    }

    if (
      s.poolSize === 0 &&
      s.activeUses === 0 &&
      s.pendingTargets === 0 &&
      s.pendingHandshakes === 0
    ) {
      assert(
        s.openSockets === 0,
        "no-socket-leaks",
        `pool.size is 0 with ${s.openSockets} leaked open sockets`
      );
    }
  },
});
