/**
 * A Linked Device's socket to one Polaris Relay (apps/relay/README.md is the contract):
 * proves the device's relay key, tracks which Hosts are online, and hands each Host's
 * records to the sessions listening for them. Reconnects with backoff and full jitter
 * while it is wanted; idle, it sends nothing (the relay pings). The relay's pings never
 * reach JS, so a socket that died without closing is found out by a session (`suspect`), or
 * when the app comes back to the front (`cameToFront`, ADR 0167).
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
} from "@polaris/protocol/relay";
import { proveToRelay, type RelayIdentity } from "@polaris/protocol/relay/party";
import { Option, Predicate } from "effect";
import { overslept } from "../suspension.ts";
import { Pacer } from "./pacer.ts";

const BACKOFF_MIN_MS = 500;

const BACKOFF_MAX_MS = 30_000;

/** A WebSocket buffers what the network can't take yet; writers wait above this. */
const MAX_BUFFERED_BYTES = 1024 * 1024;

/** How long a probe waits for the relay's answer before the socket counts as dead. */
export const PROBE_TIMEOUT_MS = 3_000;

/**
 * Coming back to the front, how long the relay has to answer before a stand-by socket is
 * dialled beside this one: a few round trips, so a live socket on a fair network dials nothing.
 */
export const STANDBY_AFTER_MS = 250;

/** Coming back to the front, a dial still unanswered after this long is given up for a new one. */
export const STALE_DIAL_MS = 3_000;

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

const isStale = (dialledAt: number) => Date.now() - dialledAt >= STALE_DIAL_MS;

const defaultSchedule: RelaySocketSchedule = (fn, ms) => {
  const id = setTimeout(fn, ms);

  return { cancel: () => clearTimeout(id) };
};

export interface RelaySocketOptions {
  readonly url: string;
  readonly identity: RelayIdentity;
  /** Reconnect after a drop; a linking socket dials once. */
  readonly reconnect: boolean;
  /** For tests: a fixed backoff instead of the jittered one. */
  readonly backoff?: ((attempt: number) => number) | undefined;
  /** For tests: a shorter wait for the relay's answer to a probe. */
  readonly probeTimeoutMs?: number | undefined;
  /** For tests: replaces `setTimeout` for the probe and stand-by waits. */
  readonly scheduleProbe?: RelaySocketSchedule | undefined;
}

/** A socket dialled beside one that may be dead; it proves nothing until it takes over. */
interface Standby {
  readonly ws: WebSocket;
  readonly dialledAt: number;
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
  /** What the socket had heard when it was asked; a stand-by dialled since moves it on. */
  private probeMark = 0;
  private probeTimer: RelaySocketTimer | null = null;
  /** When the current socket was dialled. */
  private dialledAt = 0;
  /** Counts down to dialling a stand-by. */
  private standbyTimer: RelaySocketTimer | null = null;
  private standby: Standby | null = null;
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
    this.dismissStandby();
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
    this.probeMark = this.heard;

    void this.send(address, [new Uint8Array(0)]).then((sent) => {
      if (!this.probing || this.ws !== ws || this.probeTimer !== null) return;
      this.awaitProbe(ws, reason, sent ? undefined : 0);
    });
  }

  /**
   * The app came back to the front: a pending backoff ends now, and a socket that looks open
   * proves it. One that doesn't answer within `STANDBY_AFTER_MS` gets a stand-by dialled beside
   * it, and whichever the relay answers on first is kept (ADR 0167). Calling it again, as each
   * Host on this relay does, starts nothing new.
   */
  cameToFront(): void {
    if (this.stopped || !this.options.reconnect) return;

    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
      this.attempt = 0;
      this.dial();

      return;
    }

    const ws = this.ws;

    if (ws === null) return;
    const address = this.address;

    if (!this.ready || address === null) {
      this.attempt = 0;

      if (isStale(this.dialledAt)) this.recycle("the relay did not answer");
    } else if (this.standby !== null) {
      if (isStale(this.standby.dialledAt)) this.dialStandby(ws);
    } else if (this.standbyTimer === null) this.proveAlive(ws, address);
  }

  /** Probes a socket that looks open, with a stand-by to follow if it stays silent. */
  private proveAlive(ws: WebSocket, address: RelayAddress): void {
    if (ws.readyState !== WebSocket.OPEN) {
      this.recycle("the relay socket was closed");

      return;
    }

    // An earlier suspicion's wait goes: what it heard may be from before the suspension.
    this.endProbe();
    this.probing = true;
    this.probeMark = this.heard;

    // Straight to the socket: queued uploads must not hold back the probe.
    ws.send(encodeDataFrame(RelayOp.Forward, address, new Uint8Array(0)));
    this.awaitProbe(ws, "the relay stopped answering");
    this.standbyTimer = this.schedule(() => {
      this.standbyTimer = null;

      if (this.ws === ws && this.probing) this.dialStandby(ws);
    }, STANDBY_AFTER_MS);
  }

  /** Calls `fn` after `ms` of the app running: a wait it was suspended in starts over. */
  private schedule(fn: () => void, ms: number): RelaySocketTimer {
    const since = Date.now();

    let timer = (this.options.scheduleProbe ?? defaultSchedule)(() => {
      if (overslept(since, ms)) timer = this.schedule(fn, ms);
      else fn();
    }, ms);

    return { cancel: () => timer.cancel() };
  }

  /** Recycles `ws` if nothing at all arrived on it since `probeMark` when the probe's wait ends. */
  private awaitProbe(
    ws: WebSocket,
    reason: string,
    ms = this.options.probeTimeoutMs ?? PROBE_TIMEOUT_MS
  ): void {
    this.probeTimer = this.schedule(() => {
      const silent = !this.heardSince(this.probeMark);
      this.endProbe();

      if (this.ws !== ws) return;

      if (silent) this.recycle(reason);
      else this.dismissStandby();
    }, ms);
  }

  private endProbe(): void {
    this.probeTimer?.cancel();
    this.probeTimer = null;
    this.standbyTimer?.cancel();
    this.standbyTimer = null;
    this.probing = false;
  }

  private dismissStandby(): void {
    const standby = this.standby;
    this.standby = null;
    standby?.ws.close();
  }

  private dialStandby(old: WebSocket): void {
    this.dismissStandby();

    if (this.url === null || this.ws !== old) return;
    // What was read before now may have been buffered since before the suspension.
    this.probeMark = this.heard;
    this.standby = { ws: this.connect(this.url), dialledAt: Date.now() };
  }

  /**
   * The relay greeted the stand-by: a full dial went by. Unless the old socket was heard
   * meanwhile, it is dead and the stand-by takes over. Only now does it prove the device's key,
   * since the relay closes the older of two sockets that prove the same one.
   */
  private greeted(standby: Standby, greeting: string): void {
    if (this.heardSince(this.probeMark)) {
      this.endProbe();
      this.dismissStandby();

      return;
    }

    this.recycle("the relay stopped answering");

    // A session told of the drop may have stopped this socket.
    if (!this.stopped && this.ws === standby.ws) this.control(standby.ws, greeting);
  }

  /** Drops the socket and goes on with the stand-by, or dials again at once. */
  recycle(reason: string): void {
    const ws = this.ws;

    if (ws === null || this.stopped) return;
    this.ws = null;
    ws.close();
    this.lastError = reason;

    // Before the sessions hear of it: one that reconnects at once finds the new socket.
    if (this.options.reconnect) this.replace();
    this.drop(reason);
  }

  /** The stand-by becomes the socket; without one, a new dial does. */
  private replace(): void {
    const standby = this.standby;

    if (standby === null) {
      this.dial();

      return;
    }

    this.standby = null;
    this.ws = standby.ws;
    this.dialledAt = standby.dialledAt;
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

    this.dialledAt = Date.now();
    this.ws = this.connect(this.url);
  }

  /** Opens a socket to the relay; its events count while it is the current one or the stand-by. */
  private connect(url: string): WebSocket {
    const ws = new WebSocket(url);
    ws.binaryType = "arraybuffer";

    ws.onmessage = (event) => {
      const standby = this.standby;

      if (standby?.ws === ws && Predicate.isString(event.data)) {
        this.greeted(standby, event.data);

        return;
      }

      if (this.ws !== ws) return;
      this.heard++;

      if (Predicate.isString(event.data)) this.control(ws, event.data);
      else if (event.data instanceof ArrayBuffer) this.data(new Uint8Array(event.data));
    };

    ws.onerror = () => {
      if (this.ws === ws) this.lastError = `could not reach the relay at ${url}`;
    };

    ws.onclose = (event) => {
      if (this.standby?.ws === ws) this.standby = null;

      if (this.ws === ws) this.closed(event);
    };

    return ws;
  }

  private closed(event: {
    readonly code?: number | undefined;
    readonly reason?: string | undefined;
  }): void {
    // Just back at the front, the app is waiting: no backoff for the socket it came back to.
    const awaited = this.standbyTimer !== null || this.standby !== null;
    this.ws = null;

    if (event.code !== 1000 && event.code !== 1006)
      this.lastError = `the relay closed the socket (${event.code} ${event.reason})`;

    if (!this.stopped && this.options.reconnect) {
      if (awaited) this.replace();
      else this.backOff();
    }

    this.drop(this.lastError);
  }

  private backOff(): void {
    const delay = (this.options.backoff ?? jittered)(this.attempt++);
    this.timer = setTimeout(() => {
      this.timer = null;

      if (!this.stopped) this.dial();
    }, delay);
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
        // The probe's own answer: this socket is alive.
        if (message.peer === this.address) {
          this.endProbe();
          this.dismissStandby();
        }

        this.online.delete(message.peer);
        this.lose(message.peer, "the relay could not reach the Host");
        this.notify();
        break;
    }
  }

  private authenticate(ws: WebSocket, nonce: string, limits: RelayLimits): void {
    const bytes = Option.getOrNull(decodeNonce(nonce));

    if (bytes === null || this.url === null) {
      ws.close();

      return;
    }

    this.pacer = new Pacer(limits);
    ws.send(
      encodeControl({
        t: "auth",
        role: "device",
        ...proveToRelay(this.options.identity, bytes, "device", this.url),
      })
    );
  }

  private data(bytes: Uint8Array): void {
    const frame = Option.getOrNull(decodeDataFrame(bytes));

    if (frame === null) return;

    for (const listener of this.listeners.get(frame.peer) ?? []) listener.record(frame.payload);
  }
}
