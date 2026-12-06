/**
 * A fake Host for tests: a relay `host` party that lists the gateway's link while its route is
 * on, accepts the link's Noise key from the link's address only (README: The link), and serves
 * `RemoteAgentRpcs` with the handlers a test gives. It records what each request carried.
 */
import {
  type ByteTransport,
  makeWire,
  type RemoteAgentRefused,
  RemoteAgentRpcs,
  type RemoteHostSummary,
  type RemoteToolResult,
  TransportError,
} from "@polaris/protocol";
import {
  decodeDataFrame,
  decodeRelayControl,
  encodeControl,
  encodeDataFrame,
  fromBase64Url,
  RelayAddress,
  RelayOp,
  toBase64Url,
} from "@polaris/protocol/relay";
import {
  type AcceptedHandshake,
  acceptHandshake,
  addressOf,
  generateRelayIdentity,
  generateStaticKeyPair,
  proveRelayKey,
  readRecord,
  RecordType,
  RelaySession,
} from "@polaris/protocol/relay/party";
import Noise from "noise-handshake";
import {
  Cause,
  Effect,
  Exit,
  Option,
  Predicate,
  Queue,
  Redacted,
  Schema,
  Scope,
  Stream,
} from "effect";
import { RpcSerialization, RpcServer } from "effect/rpc";
import type { FromClientEncoded } from "effect/rpc/RpcMessage";

export interface HostHandlers {
  readonly summary: (token: string) => Effect.Effect<RemoteHostSummary, RemoteAgentRefused>;
  readonly call: (
    token: string,
    tool: string,
    input: Schema.Json
  ) => Effect.Effect<RemoteToolResult, RemoteAgentRefused>;
}

export interface Received {
  readonly rpc: "remoteAgent.summary" | "remoteAgent.call";
  readonly token: string;
  readonly tool: string | null;
  readonly input: unknown;
}

const sameBytes = (a: Uint8Array, b: Uint8Array) =>
  a.byteLength === b.byteLength && a.every((byte, i) => byte === b[i]);

/** Serves `RemoteAgentRpcs` on one session's bytes until its scope closes. */
const serve = (transport: ByteTransport, handlers: HostHandlers, received: Array<Received>) =>
  Effect.gen(function* () {
    const serialization = RpcSerialization.json;
    const parser = serialization.makeUnsafe();
    const disconnects = yield* Queue.unbounded<number>();
    let write!: (clientId: number, message: FromClientEncoded) => Effect.Effect<void>;
    let sendJson: (text: string) => Effect.Effect<void> = () => Effect.void;

    const protocol = yield* RpcServer.Protocol.make((writeRequest) => {
      write = writeRequest;

      return Effect.succeed({
        disconnects,
        send: (_clientId, response) => {
          const text = parser.encode(response);

          return Predicate.isString(text) ? sendJson(text) : Effect.void;
        },
        end: () => Effect.void,
        clientIds: Effect.succeed(new Set([0])),
        initialMessage: Effect.succeedNone,
        supportsAck: true,
        supportsTransferables: false,
        supportsSpanPropagation: false,
        supportsNotifications: false,
        codecFor: serialization.codecFor,
      });
    });

    const wire = yield* makeWire(
      transport,
      (text) =>
        // SAFETY: as in Effect's own RpcServer protocols, RpcServer decodes each payload.
        Effect.forEach(
          parser.decode(text) as ReadonlyArray<FromClientEncoded>,
          (m) => write(0, m),
          {
            discard: true,
          }
        ),
      { blobIdPrefix: "d" }
    );

    sendJson = (text) => Effect.ignore(wire.sendJson(text));

    const layer = RemoteAgentRpcs.toLayer({
      "remoteAgent.summary": ({ token }) => {
        received.push({
          rpc: "remoteAgent.summary",
          token: Redacted.value(token),
          tool: null,
          input: null,
        });

        return handlers.summary(Redacted.value(token));
      },
      "remoteAgent.call": ({ token, tool, input }) => {
        received.push({ rpc: "remoteAgent.call", token: Redacted.value(token), tool, input });

        return handlers.call(Redacted.value(token), tool, input);
      },
    });

    yield* RpcServer.make(RemoteAgentRpcs).pipe(
      Effect.provideService(RpcServer.Protocol, protocol),
      Effect.provide(layer),
      Effect.forkScoped
    );
  });

export interface FakeHostOptions {
  /** `classical`: a Host that predates the hybrid handshake and answers only `/2` inits. */
  readonly handshake?: "hybrid" | "classical";
}

/** A `/2` Host's `acceptHandshake`: plain Noise IK, as the release before ADR 0127 ran it. */
const acceptClassic = (
  local: { readonly publicKey: Uint8Array; readonly secretKey: Uint8Array },
  init: Uint8Array,
  isLinked: (deviceStatic: Uint8Array) => boolean
): AcceptedHandshake => {
  const { tag, body } = readRecord(init);
  const noise = new Noise("IK", false, local);
  noise.initialise(new TextEncoder().encode("polaris-relay-e2e/2"));
  noise.recv(body.slice());

  if (noise.rs === null || !isLinked(noise.rs)) throw new Error("not linked");
  const reply = Uint8Array.from([RecordType.Reply, ...tag, ...noise.send()]);

  return {
    session: new RelaySession(tag.slice(), noise.rs, noise.hash, noise.tx, noise.rx),
    reply,
  };
};

export const startFakeHost = async (
  relayUrl: string,
  handlers: HostHandlers,
  options: FakeHostOptions = {}
) => {
  const identity = generateRelayIdentity();
  const noise = generateStaticKeyPair();
  const address = await addressOf(identity);
  const received: Array<Received> = [];
  let link: { address: RelayAddress; noiseKey: Uint8Array } | null = null;
  let handshakes = 0;

  const sessions = new Map<
    string,
    {
      session: RelaySession;
      queue: Queue.Queue<Uint8Array, TransportError | Cause.Done>;
      scope: Scope.Closeable;
    }
  >();

  let ws: WebSocket | null = null;

  const send = (peer: string, record: Uint8Array) =>
    ws?.send(encodeDataFrame(RelayOp.Forward, peer, record));

  const endSessions = () => {
    for (const { queue, scope } of sessions.values()) {
      Queue.endUnsafe(queue);
      void Effect.runPromise(Scope.close(scope, Exit.void));
    }

    sessions.clear();
  };

  const accept = (peer: string, record: Uint8Array) => {
    const isLinked = (deviceStatic: Uint8Array) =>
      link !== null && peer === link.address && sameBytes(deviceStatic, link.noiseKey);

    const accepted =
      options.handshake === "classical"
        ? acceptClassic(noise, record, isLinked)
        : acceptHandshake(noise, record, isLinked);

    handshakes++;
    const queue = Effect.runSync(Queue.unbounded<Uint8Array, TransportError | Cause.Done>());
    const scope = Effect.runSync(Scope.make());
    const session = accepted.session;
    sessions.set(toBase64Url(session.tag), { session, queue, scope });

    const transport: ByteTransport = {
      incoming: Stream.fromQueue(queue),
      write: (bytes) =>
        Effect.sync(() => {
          for (const sealed of session.seal(bytes)) send(peer, sealed);
        }),
      close: Effect.void,
    };

    send(peer, accepted.reply);
    void Effect.runPromise(serve(transport, handlers, received).pipe(Scope.provide(scope)));
  };

  const onData = (bytes: Uint8Array) => {
    const frame = Option.getOrNull(decodeDataFrame(bytes));

    if (frame === null) return;

    try {
      const { type, tag } = readRecord(frame.payload);

      if (type === RecordType.Init) return accept(frame.peer, frame.payload);
      const open = sessions.get(toBase64Url(tag));

      if (type === RecordType.Data && open !== undefined)
        Queue.offerUnsafe(open.queue, open.session.open(frame.payload));
    } catch {
      // A refused handshake gets no answer, as on a real Host.
    }
  };

  const peers = () => (link === null ? [] : [link.address]);

  /** One dial; false when the relay refused it (429 from a test relay with a small burst). */
  const dial = () =>
    new Promise<boolean>((resolve) => {
      const socket = new WebSocket(relayUrl);
      socket.binaryType = "arraybuffer";
      ws = socket;
      socket.onclose = () => resolve(false);

      socket.onmessage = (event) => {
        if (event.data instanceof ArrayBuffer) return onData(new Uint8Array(event.data));

        if (!Predicate.isString(event.data)) return;
        const message = Option.getOrNull(decodeRelayControl(event.data));

        if (message?.t === "challenge") {
          const nonce = Option.getOrThrow(fromBase64Url(message.nonce));
          socket.send(
            encodeControl({
              t: "auth",
              role: "host",
              key: toBase64Url(identity.publicKey),
              sig: toBase64Url(proveRelayKey(identity, nonce, "host")),
              peers: peers(),
            })
          );
        } else if (message?.t === "ready") resolve(true);
        else if (message?.t === "presence" && !message.online) endSessions();
      };
    });

  const connect = async () => {
    while (!(await dial())) await Bun.sleep(50);
  };

  await connect();

  return {
    address,
    noiseKey: toBase64Url(noise.publicKey),
    received,
    get handshakes() {
      return handshakes;
    },
    /** Turns the route on: lists the gateway's link and accepts its key. */
    allow: (linkAddress: string, linkNoiseKey: string) => {
      link = {
        address: Schema.decodeSync(RelayAddress)(linkAddress),
        noiseKey: Option.getOrThrow(fromBase64Url(linkNoiseKey)),
      };
      ws?.send(encodeControl({ t: "peers", peers: peers() }));
    },
    /** Turns the route off: unlists the link and ends its sessions. */
    disallow: () => {
      link = null;
      ws?.send(encodeControl({ t: "peers", peers: [] }));
      endSessions();
    },
    /** The Host goes offline. */
    stop: () => {
      endSessions();
      ws?.close();
      ws = null;
    },
  };
};

export type FakeHost = Awaited<ReturnType<typeof startFakeHost>>;
