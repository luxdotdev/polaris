/**
 * One Host link's relay socket (apps/relay/README.md is the contract): dials as a `device`,
 * proves the link's key, and hears one peer, the Host. An upgrade the relay refuses as too
 * many or too fast (429) or full (503) is dialled again with backoff until the deadline.
 */
import {
  decodeDataFrame,
  decodeRelayControl,
  encodeControl,
  encodeDataFrame,
  fromBase64Url,
  type RelayAddress,
  RelayOp,
  toBase64Url,
} from "@polaris/protocol/relay";
import {
  addressOf,
  proveGatewayKey,
  proveRelayKey,
  type RelayIdentity,
} from "@polaris/protocol/relay/party";
import { Option, Predicate, Schema } from "effect";

/** First retry after a refused upgrade; doubles up to the cap, with full jitter. */
const BACKOFF_MIN_MS = 250;

const BACKOFF_MAX_MS = 4_000;

/** A WebSocket buffers what the network can't take yet; writers wait above this. */
const MAX_BUFFERED_BYTES = 1024 * 1024;

/**
 * `refused`: the relay kept refusing the upgrade (429, 503) until the deadline.
 * `unreachable`: no relay answered at that URL. `rejected`: it closed the socket before `ready`
 * (a failed key proof, say).
 */
export class RelayDialError extends Schema.TaggedError<RelayDialError>()("RelayDialError", {
  reason: Schema.Literals(["refused", "unreachable", "rejected"]),
  message: Schema.String,
}) {}

/** How the socket ended: the Host's presence, a newer socket (4409), or anything else. */
export type SocketEnd = "presence" | "replaced" | "closed";

export interface LinkSocketEvents {
  readonly record: (record: Uint8Array) => void;
  /** The relay dropped a forward to the Host: it is offline or does not list this link. */
  readonly unreachable: () => void;
  readonly ended: (why: SocketEnd) => void;
}

export interface DialOptions {
  readonly url: string;
  readonly identity: RelayIdentity;
  readonly host: RelayAddress;
  /** Epoch ms after which a refused upgrade is not retried. */
  readonly deadline: number;
  /** For tests: the wait before retry `attempt` (0-based). */
  readonly backoff?: ((attempt: number) => number) | undefined;
  /** The gateway key, whose proof on this socket lifts the relay's per-address cap. */
  readonly gatewayKey?: RelayIdentity | undefined;
}

const jittered = (attempt: number) =>
  Math.random() * Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** attempt);

/** Bun reports a refused upgrade as an error event whose message names the status. */
const refusedStatus = (message: string) => /status code: (429|503)\b/.exec(message) !== null;

const errorMessage = (event: Event) =>
  Predicate.hasProperty(event, "message") && Predicate.isString(event.message) ? event.message : "";

type Attempt =
  | { readonly kind: "ready"; readonly ws: WebSocket; readonly first: ReadonlyArray<string> }
  | { readonly kind: "refused" | "unreachable" | "rejected"; readonly message: string };

const REPLACED = 4409;

/** Proves the link's key and, with a gateway key, the gateway's (apps/relay README: Gateways). */
const authenticate = async (ws: WebSocket, options: DialOptions, nonce: Uint8Array) => {
  const auth = {
    t: "auth" as const,
    role: "device" as const,
    key: toBase64Url(options.identity.publicKey),
    sig: toBase64Url(proveRelayKey(options.identity, nonce, "device")),
  };

  const { gatewayKey } = options;

  ws.send(
    encodeControl(
      gatewayKey === undefined
        ? auth
        : {
            ...auth,
            gateway: proveGatewayKey(gatewayKey, nonce, await addressOf(options.identity)),
          }
    )
  );
};

/** One dial: resolves at `ready`, or with why it never got there. */
const dialOnce = (options: DialOptions): Promise<Attempt> =>
  new Promise((resolve) => {
    const ws = new WebSocket(options.url);
    ws.binaryType = "arraybuffer";
    let error = "";
    /** Control messages after `ready` that arrived before the caller listens (presence). */
    const early: Array<string> = [];
    let ready = false;

    const timer = setTimeout(
      () => {
        ws.close();
        resolve({ kind: "unreachable", message: "the relay did not answer in time" });
      },
      Math.max(0, options.deadline - Date.now())
    );

    ws.onerror = (event) => {
      error = errorMessage(event);
    };

    ws.onclose = (event) => {
      clearTimeout(timer);

      if (ready) return;

      if (refusedStatus(error)) resolve({ kind: "refused", message: error });
      else if (event.code === 1006 && error !== "")
        resolve({ kind: "unreachable", message: error });
      else resolve({ kind: "rejected", message: `the relay closed the socket (${event.code})` });
    };

    ws.onmessage = (event) => {
      if (!Predicate.isString(event.data)) return;
      const message = Option.getOrNull(decodeRelayControl(event.data));

      if (ready || message === null) {
        if (ready) early.push(event.data);

        return;
      }

      if (message.t === "challenge") {
        const nonce = Option.getOrNull(fromBase64Url(message.nonce));

        if (nonce === null) return ws.close();
        void authenticate(ws, options, nonce);
      } else if (message.t === "ready") {
        ready = true;
        clearTimeout(timer);
        resolve({ kind: "ready", ws, first: early });
      }
    };
  });

export class LinkSocket {
  private ended = false;

  private constructor(
    private readonly ws: WebSocket,
    private readonly host: RelayAddress,
    private readonly events: LinkSocketEvents,
    early: ReadonlyArray<string>
  ) {
    ws.onmessage = (event) => {
      if (Predicate.isString(event.data)) this.control(event.data);
      else if (event.data instanceof ArrayBuffer) this.data(new Uint8Array(event.data));
    };

    ws.onclose = (event) => this.end(event.code === REPLACED ? "replaced" : "closed");

    for (const text of early) this.control(text);
  }

  /** Dials until `ready`; a 429 or 503 upgrade is tried again with backoff until the deadline. */
  static async dial(options: DialOptions, events: LinkSocketEvents): Promise<LinkSocket> {
    for (let attempt = 0; ; attempt++) {
      const result = await dialOnce(options);

      if (result.kind === "ready")
        return new LinkSocket(result.ws, options.host, events, result.first);
      const wait = (options.backoff ?? jittered)(attempt);

      if (result.kind !== "refused" || Date.now() + wait >= options.deadline)
        throw new RelayDialError({ reason: result.kind, message: result.message });
      await Bun.sleep(wait);
    }
  }

  get open(): boolean {
    return !this.ended;
  }

  /** Sends records to the Host in order; false once the socket is gone. */
  async send(records: ReadonlyArray<Uint8Array>): Promise<boolean> {
    for (const record of records) {
      if (this.ended || this.ws.readyState !== WebSocket.OPEN) return false;
      this.ws.send(encodeDataFrame(RelayOp.Forward, this.host, record));
    }

    while (!this.ended && this.ws.bufferedAmount > MAX_BUFFERED_BYTES) await Bun.sleep(20);

    return !this.ended;
  }

  close(): void {
    this.end("closed");
    this.ws.close();
  }

  private end(why: SocketEnd): void {
    if (this.ended) return;
    this.ended = true;
    this.events.ended(why);
  }

  private control(text: string): void {
    const message = Option.getOrNull(decodeRelayControl(text));

    if (message === null) return;

    if (message.t === "presence" && message.peer === this.host && !message.online) {
      this.end("presence");
      this.ws.close();
    } else if (message.t === "unreachable" && message.peer === this.host) this.events.unreachable();
  }

  private data(bytes: Uint8Array): void {
    const frame = Option.getOrNull(decodeDataFrame(bytes));

    if (frame !== null && frame.peer === this.host) this.events.record(frame.payload);
  }
}
