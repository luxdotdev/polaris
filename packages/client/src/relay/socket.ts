/**
 * A Linked Device's socket to one Polaris Relay (apps/relay/README.md is the contract):
 * proves the device's relay key, tracks which Hosts are online, and hands each Host's
 * records to the sessions listening for them. Reconnects with backoff and full jitter
 * while it is wanted; idle, it sends nothing (the relay pings). The relay's pings never
 * reach JS, so a socket that died without closing is found out by a session (`suspect`).
 */
import {
  decodeDataFrame,
  decodeNonce,
  decodeRelayControl,
  encodeControl,
  encodeDataFrame,
  parseRelayUrl,
  type RelayAddress,
  type RelayLimits,
  RelayOp,
  type UnboundProofs,
} from "@polaris/protocol/relay";
import { proveToRelay, type RelayIdentity } from "@polaris/protocol/relay/party";
import { Option, Predicate } from "effect";
import { Pacer } from "./pacer.ts";

const BACKOFF_MIN_MS = 500;

const BACKOFF_MAX_MS = 30_000;

/** A WebSocket buffers what the network can't take yet; writers wait above this. */
const MAX_BUFFERED_BYTES = 1024 * 1024;

/** How long a probe waits for the relay's answer before the socket counts as dead. */
export const PROBE_TIMEOUT_MS = 3_000;

const jittered = (attempt: number) =>
  Math.random() * Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** attempt);

/** What a session hears about its Host on this socket. */
export interface PeerListener {
  readonly record: (record: Uint8Array) => void;
  /** The Host went offline, the relay dropped a forward to it, or this socket dropped. */
  readonly lost: (reason: string) => void;
}

export interface RelaySocketTimer {
  readonly cancel: () => void;
}

export type RelaySocketSchedule = (fn: () => void, ms: number) => RelaySocketTimer;

const defaultSchedule: RelaySocketSchedule = (fn, ms) => {
  const id = setTimeout(fn, ms);

  return { cancel: () => clearTimeout(id) };
};

export interface RelaySocketOptions {
  readonly url: string;
  readonly identity: RelayIdentity;
  /** Reconnect after a drop; a linking socket dials once. */
  readonly reconnect: boolean;
  /** What to do with a nonce that asks for no bound proof; the protocol's default when absent. */
  readonly unboundProofs?: UnboundProofs | undefined;
  /** For tests: a fixed backoff instead of the jittered one. */
  readonly backoff?: ((attempt: number) => number) | undefined;
  /** For tests: a shorter wait for the relay's answer to a probe. */
  readonly probeTimeoutMs?: number | undefined;
  /** For tests: replaces `setTimeout` for the probe wait. */
  readonly scheduleProbe?: RelaySocketSchedule | undefined;
}

export class RelaySocket {
  private ws: WebSocket | null = null;
  private ready = false;
  private stopped = false;
  private attempt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pacer: Pacer | null = null;
  /** This device's own address, as the relay's `ready` named it. */
  private address: RelayAddress | null = null;
  private probing = false;
  private probeTimer: RelaySocketTimer | null = null;
  private readonly online = new Set<string>();
  private readonly listeners = new Map<string, Set<PeerListener>>();
  private readonly waiters = new Set<() => void>();
  /** How many messages arrived on this socket since it was made, across reconnects. */
  private heard = 0;
  /** Why the last attempt ended, for a session that gives up waiting. */
  lastError = "not connected yet";

  private readonly url: string | null;

  constructor(private readonly options: RelaySocketOptions) {
    this.url = parseRelayUrl(options.url)?.href ?? null;
  }

  get isReady(): boolean {
    return this.ready;
  }

  start(): void {
    if (this.stopped || this.ws !== null || this.timer !== null) return;
    this.dial();
  }

  stop(): void {
    this.stopped = true;

    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.ws?.close();
    this.drop("the relay socket was closed");
  }

  /** A mark of what this socket has heard so far, for `heardSince`. */
  get heardMark(): number {
    return this.heard;
  }

  /** The relay sent anything at all (to any session) after `mark`. */
  heardSince(mark: number): boolean {
    return this.heard > mark;
  }

  /**
   * A session found the socket silent, as a socket that died without closing looks (a network
   * change, a suspended app), or as a Host that refuses a handshake looks. Asks the relay for
   * an answer it always gives (a forward to this device itself comes back `unreachable`) and
   * recycles the socket only when that goes unanswered too, so other sessions on it live on
   * (ADR 0118).
   */
  suspect(reason: string): void {
    const ws = this.ws;
    const address = this.address;

    if (ws === null || this.stopped || this.probing) return;

    if (!this.ready || address === null) {
      this.recycle(reason);

      return;
    }

    this.probing = true;
    const mark = this.heard;

    void this.send(address, [new Uint8Array(0)]).then((sent) => {
      if (!this.probing || this.ws !== ws) return;

      this.probeTimer = (this.options.scheduleProbe ?? defaultSchedule)(
        () => {
          this.endProbe();

          if (this.ws === ws && !this.heardSince(mark)) this.recycle(reason);
        },
        sent ? (this.options.probeTimeoutMs ?? PROBE_TIMEOUT_MS) : 0
      );
    });
  }

  private endProbe(): void {
    this.probeTimer?.cancel();
    this.probeTimer = null;
    this.probing = false;
  }

  /** Drops the socket and dials again at once. */
  recycle(reason: string): void {
    const ws = this.ws;

    if (ws === null || this.stopped) return;
    this.ws = null;
    ws.close();
    this.lastError = reason;
    this.drop(reason);

    if (this.options.reconnect) this.dial();
  }

  /** True once the relay said `peer` is online on this socket, since the last connect. */
  isOnline(peer: RelayAddress): boolean {
    return this.online.has(peer);
  }

  /** Resolves on the next change: ready, a presence, or a drop. */
  changed(): Promise<void> {
    return new Promise((resolve) => this.waiters.add(resolve));
  }

  listen(peer: RelayAddress, listener: PeerListener): () => void {
    const set = this.listeners.get(peer) ?? new Set();
    set.add(listener);
    this.listeners.set(peer, set);

    // Removes only this listener, and the peer's set only while it is still the one in the map.
    return () => {
      if (!set.delete(listener)) return;

      if (set.size === 0 && this.listeners.get(peer) === set) this.listeners.delete(peer);
    };
  }

  /** Sends records to `peer` in order, paced under the relay's rates; false when not ready. */
  async send(peer: RelayAddress, records: ReadonlyArray<Uint8Array>): Promise<boolean> {
    const ws = this.ws;
    const pacer = this.pacer;

    if (!this.ready || ws === null || pacer === null) return false;
    let sent = true;

    await pacer.enqueue(records, (record) => {
      if (this.ws !== ws || ws.readyState !== WebSocket.OPEN) sent = false;
      else ws.send(encodeDataFrame(RelayOp.Forward, peer, record));
    });

    while (sent && this.ws === ws && ws.bufferedAmount > MAX_BUFFERED_BYTES)
      await new Promise((resolve) => setTimeout(resolve, 20));

    return sent && this.ws === ws;
  }

  private notify(): void {
    const waiters = [...this.waiters];
    this.waiters.clear();

    for (const wake of waiters) wake();
  }

  private lose(peer: string, reason: string): void {
    for (const listener of this.listeners.get(peer) ?? []) listener.lost(reason);
  }

  private drop(reason: string): void {
    const wasReady = this.ready;
    this.endProbe();
    this.ready = false;
    this.pacer = null;
    this.online.clear();

    if (wasReady) for (const peer of this.listeners.keys()) this.lose(peer, reason);
    this.notify();
  }

  private dial(): void {
    if (this.url === null) {
      this.lastError = "invalid relay URL";
      this.notify();

      return;
    }

    const ws = new WebSocket(this.url);
    ws.binaryType = "arraybuffer";
    this.ws = ws;

    ws.onmessage = (event) => {
      if (this.ws !== ws) return;
      this.heard++;

      if (Predicate.isString(event.data)) this.control(ws, event.data);
      else if (event.data instanceof ArrayBuffer) this.data(new Uint8Array(event.data));
    };

    ws.onerror = () => {
      this.lastError = `could not reach the relay at ${this.url}`;
    };

    ws.onclose = (event) => {
      if (this.ws !== ws) return;
      this.ws = null;

      if (event.code !== 1000 && event.code !== 1006)
        this.lastError = `the relay closed the socket (${event.code} ${event.reason})`;
      this.drop(this.lastError);

      if (this.stopped || !this.options.reconnect) return;
      const delay = (this.options.backoff ?? jittered)(this.attempt++);
      this.timer = setTimeout(() => {
        this.timer = null;

        if (!this.stopped) this.dial();
      }, delay);
    };
  }

  private control(ws: WebSocket, text: string): void {
    const message = Option.getOrNull(decodeRelayControl(text));

    // Unknown or newer messages (e.g. host-only ones) are not the device's business.
    if (message === null) return;

    switch (message.t) {
      case "challenge":
        this.authenticate(ws, message.nonce, message.limits);
        break;
      case "ready":
        this.ready = true;
        this.address = message.address;
        this.attempt = 0;
        this.notify();
        break;
      case "presence":
        if (message.online) this.online.add(message.peer);
        else {
          this.online.delete(message.peer);
          this.lose(message.peer, "the Host went offline on the relay");
        }

        this.notify();
        break;
      case "unreachable":
        this.online.delete(message.peer);
        this.lose(message.peer, "the relay could not reach the Host");
        this.notify();
        break;
    }
  }

  private authenticate(ws: WebSocket, nonce: string, limits: RelayLimits): void {
    const { identity, unboundProofs } = this.options;
    const url = this.url;

    const proof = Option.getOrNull(
      Option.flatMap(decodeNonce(nonce), (bytes) =>
        url === null ? Option.none() : proveToRelay(identity, bytes, "device", url, unboundProofs)
      )
    );

    if (proof === null) {
      ws.close();

      return;
    }

    this.pacer = new Pacer(limits);
    ws.send(encodeControl({ t: "auth", role: "device", ...proof }));
  }

  private data(bytes: Uint8Array): void {
    const frame = Option.getOrNull(decodeDataFrame(bytes));

    if (frame === null) return;

    for (const listener of this.listeners.get(frame.peer) ?? []) listener.record(frame.payload);
  }
}
