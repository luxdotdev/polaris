/**
 * A Linked Device for tests: dials the relay with its own relay identity, links with a
 * link string, and opens a session whose ByteTransport an RPC client speaks over, as
 * the Mobile App does. Also starts a real relay process (apps/relay's binary).
 */
import {
  type ByteTransport,
  decodeLinkString,
  encodeLinkRequest,
  type LinkPayload,
  TransportError,
} from "@polaris/protocol";
import {
  decodeDataFrame,
  decodeRelayControl,
  encodeControl,
  encodeDataFrame,
  fromBase64Url,
  type RelayAddress,
  RelayOp,
  relayAddress,
  toBase64Url,
} from "@polaris/protocol/relay";
import {
  generateRelayIdentity,
  generateStaticKeyPair,
  linkIdentity,
  linkProof,
  proveRelayKey,
  RelayInitiator,
  type RelayIdentity,
  type RelaySession,
  type StaticKeyPair,
} from "@polaris/protocol/relay/party";
import { relayBinary } from "@polaris/relay/testing/binary";
import { Cause, Effect, Option, Predicate, Queue, Stream } from "effect";

const key = (text: string) => Option.getOrThrow(fromBase64Url(text));

/** One relay socket authenticated as a device; data frames from the host queue up. */
export class DeviceSocket {
  private readonly frames: Array<Uint8Array> = [];
  private waiter: (() => void) | null = null;
  readonly closed: Promise<number>;

  private constructor(readonly ws: WebSocket) {
    ws.binaryType = "arraybuffer";
    this.closed = new Promise((resolve) => ws.addEventListener("close", (e) => resolve(e.code)));
    ws.addEventListener("message", (event) => {
      if (event.data instanceof ArrayBuffer) {
        const frame = Option.getOrThrow(decodeDataFrame(new Uint8Array(event.data)));
        this.frames.push(frame.payload.slice());
        this.waiter?.();
      }
    });
    ws.addEventListener("close", () => this.waiter?.());
  }

  static async connect(url: string, identity: RelayIdentity): Promise<DeviceSocket> {
    const ws = new WebSocket(url);
    const socket = new DeviceSocket(ws);

    const challenge = await new Promise<string>((resolve, reject) => {
      ws.addEventListener("message", (event) => {
        if (!Predicate.isString(event.data)) return;
        const message = Option.getOrNull(decodeRelayControl(event.data));

        if (message?.t === "challenge") resolve(message.nonce);
      });
      ws.addEventListener("close", () => reject(new Error("relay closed before the challenge")));
    });

    const ready = new Promise<void>((resolve) =>
      ws.addEventListener("message", (event) => {
        if (Predicate.isString(event.data) && event.data.includes('"ready"')) resolve();
      })
    );

    ws.send(
      encodeControl({
        t: "auth",
        role: "device",
        key: toBase64Url(identity.publicKey),
        sig: toBase64Url(proveRelayKey(identity, key(challenge), "device")),
      })
    );
    await ready;

    return socket;
  }

  send(peer: RelayAddress, record: Uint8Array): void {
    this.ws.send(encodeDataFrame(RelayOp.Forward, peer, record));
  }

  get isOpen(): boolean {
    return this.ws.readyState === WebSocket.OPEN;
  }

  /** The next record from the host; null once the socket closed, or after `ms` when given. */
  async next(ms?: number): Promise<Uint8Array | null> {
    if (this.frames.length === 0 && this.ws.readyState !== WebSocket.CLOSED) {
      await new Promise<void>((resolve) => {
        const timer = ms === undefined ? undefined : setTimeout(resolve, ms);

        this.waiter = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      this.waiter = null;
    }

    return this.frames.shift() ?? null;
  }

  close(): void {
    this.ws.close();
  }
}

export interface TestDevice {
  readonly identity: RelayIdentity;
  readonly address: RelayAddress;
  readonly noise: StaticKeyPair;
}

export const makeDevice = async (): Promise<TestDevice> => {
  const identity = generateRelayIdentity();

  return {
    identity,
    address: await relayAddress(identity.publicKey),
    noise: generateStaticKeyPair(),
  };
};

/**
 * Handshakes with the host, asking again every second until it answers. A host refuses by not
 * answering: pass `tries` to expect that, and null says none of them was answered.
 */
export const handshake = async (
  socket: DeviceSocket,
  host: { readonly address: RelayAddress; readonly noiseKey: Uint8Array },
  noise: StaticKeyPair,
  payload?: Uint8Array,
  tries = Number.POSITIVE_INFINITY
): Promise<RelaySession | null> => {
  const sent: Array<RelayInitiator> = [];

  // The host may not be online yet right after a reconnect: retry, ignoring stale replies.
  while (sent.length < tries && socket.isOpen) {
    const initiator = new RelayInitiator(noise, host.noiseKey, payload);
    sent.push(initiator);
    socket.send(host.address, initiator.init);
    const deadline = Date.now() + 1_000;

    for (
      let reply = await socket.next(1_000);
      reply !== null;
      reply = await socket.next(deadline - Date.now())
    ) {
      // A link's secret works once, so a late answer to an earlier try is the only one it gets.
      const answerable = payload === undefined ? [initiator] : sent;
      const tag = reply.subarray(1, 9);
      const answered = answerable.find((one) => tag.every((byte, i) => byte === one.tag[i]));

      if (answered !== undefined) return answered.finish(reply);
    }
  }

  return null;
};

/** Links `device` with the link string's secret; `linked` is false only when all `tries` went unanswered. */
export const link = async (
  linkString: string,
  device: TestDevice,
  name: string,
  options: {
    /** Proves with this secret instead of the link's, as a forger would. */
    readonly proofSecret?: Uint8Array;
    /** How often to ask a host expected to refuse. */
    readonly tries?: number;
  } = {}
) => {
  const payload: LinkPayload = Option.getOrThrow(decodeLinkString(linkString)).link;
  const secret = key(payload.secret);
  const socket = await DeviceSocket.connect(payload.relayUrl, linkIdentity(secret));

  const request = encodeLinkRequest({
    v: 1,
    address: device.address,
    name,
    proof: toBase64Url(
      linkProof(options.proofSecret ?? secret, device.noise.publicKey, device.address)
    ),
  });

  const session = await handshake(
    socket,
    { address: payload.hostAddress, noiseKey: key(payload.hostNoiseKey) },
    device.noise,
    new TextEncoder().encode(request),
    options.tries
  );

  socket.close();

  return { linked: session !== null, payload };
};

/** The session as a ByteTransport: what an RPC client writes is sealed for the host. */
export const sessionTransport = (
  socket: DeviceSocket,
  hostAddress: RelayAddress,
  session: RelaySession
): ByteTransport => {
  const queue = Effect.runSync(Queue.unbounded<Uint8Array, Cause.Done>());

  void (async () => {
    for (;;) {
      const record = await socket.next();

      if (record === null) break;

      try {
        Queue.offerUnsafe(queue, session.open(record));
      } catch {
        break;
      }
    }

    Queue.endUnsafe(queue);
  })();

  return {
    incoming: Stream.fromQueue(queue),
    write: (bytes) =>
      socket.ws.readyState === WebSocket.OPEN
        ? Effect.sync(() =>
            session.seal(bytes).forEach((record) => socket.send(hostAddress, record))
          )
        : Effect.fail(new TransportError({ message: "relay socket closed" })),
    close: Effect.sync(() => socket.close()),
  };
};

/**
 * Several sessions over one device socket, as one device signed in to several Accounts has:
 * each record goes to the session whose tag it carries. Use instead of `handshake` and
 * `sessionTransport`, which read every record of the socket.
 */
export const sessionMux = (socket: DeviceSocket, hostAddress: RelayAddress) => {
  const byTag = new Map<string, (record: Uint8Array) => void>();
  const tagOf = (record: Uint8Array) => toBase64Url(record.subarray(1, 9));

  void (async () => {
    for (;;) {
      const record = await socket.next();

      if (record === null) return;
      byTag.get(tagOf(record))?.(record);
    }
  })();

  /** Handshakes with `payload` in the init; null when the host never replies (refused). */
  const open = async (
    hostNoiseKey: Uint8Array,
    noise: StaticKeyPair,
    payload?: Uint8Array,
    waitMs = 1_500
  ): Promise<ByteTransport | null> => {
    const initiator = new RelayInitiator(noise, hostNoiseKey, payload);
    const tag = toBase64Url(initiator.tag);

    const reply = await new Promise<Uint8Array | null>((resolve) => {
      byTag.set(tag, resolve);
      setTimeout(() => resolve(null), waitMs);
      socket.send(hostAddress, initiator.init);
    });

    if (reply === null) {
      byTag.delete(tag);

      return null;
    }

    const session = initiator.finish(reply);
    const queue = Effect.runSync(Queue.unbounded<Uint8Array, Cause.Done>());
    byTag.set(tag, (record) => {
      Queue.offerUnsafe(queue, session.open(record));
    });

    return {
      incoming: Stream.fromQueue(queue),
      write: (bytes) =>
        Effect.sync(() =>
          session.seal(bytes).forEach((record) => socket.send(hostAddress, record))
        ),
      close: Effect.sync(() => {
        byTag.delete(tag);
      }),
    };
  };

  /** `open`, asked again until the host answers. */
  const opened = async (hostNoiseKey: Uint8Array, noise: StaticKeyPair, payload?: Uint8Array) => {
    for (;;) {
      const transport = await open(hostNoiseKey, noise, payload);

      if (transport !== null) return transport;

      if (!socket.isOpen) throw new Error("the relay socket closed before the host answered");
    }
  };

  return { open, opened };
};

/** A free TCP port on loopback. */
export const freePort = (): number => {
  const listener = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: { data: () => undefined },
  });

  const port = listener.port;
  listener.stop(true);

  return port;
};

// Built here, as the file loads, so no test's timeout pays for a cold build.
const relay = relayBinary();

/** Runs the real relay (apps/relay's binary) on `port` until `stop`. */
export const startRelay = async (port = freePort(), env: Readonly<Record<string, string>> = {}) => {
  const child = Bun.spawn([relay], {
    env: {
      ...process.env,
      PORT: String(port),
      POLARIS_RELAY_HOSTNAME: "127.0.0.1",
      POLARIS_RELAY_CONNECT_BURST_PER_IP: "200",
      ...env,
    },
    stdout: "pipe",
    stderr: "inherit",
  });

  const reader = child.stdout.getReader();
  let text = "";
  const logListeners = new Set<() => void>();

  while (!text.includes('"relay.start"')) {
    const { value, done } = await reader.read();

    if (done) throw new Error("the relay exited");
    text += new TextDecoder().decode(value);
  }

  // Keep draining its log so the pipe never fills, and keep it for tests that read it.
  void (async () => {
    for (;;) {
      const { value, done } = await reader.read();

      if (done) break;
      text += new TextDecoder().decode(value);

      for (const listener of logListeners) listener();
    }
  })();

  return {
    port,
    /** Everything the relay logged so far. */
    log: () => text,
    /** Resolves when stdout contains the entry. */
    waitForLog: (entry: string) =>
      new Promise<void>((resolve) => {
        const check = () => {
          if (!text.includes(entry)) return;
          logListeners.delete(check);
          resolve();
        };

        logListeners.add(check);
        check();
      }),
    url: `ws://127.0.0.1:${port}/v1`,
    stop: async () => {
      child.kill("SIGTERM");
      await child.exited;
    },
  };
};
