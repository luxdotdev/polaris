/**
 * In-process fake Host Daemon behind a fake Relay SessionSocket for testing `@polaris/web`'s
 * Relay bridge over the real Noise handshake (`acceptHandshake`), real `relaySessionTransport`,
 * real Wire framing + blobs (`makeWire`), and real `DaemonRpcs` JSON messages.
 */
import {
  type ByteTransport,
  Capability,
  Hello,
  HostId,
  HostInfo,
  makeWire,
  NotGranted,
  PROTOCOL_VERSION,
  type TransportError,
  type Wire,
} from "@polaris/protocol";
import { type RelayAddress, relayAddress, toBase64Url } from "@polaris/protocol/relay";
import {
  acceptHandshake,
  generateStaticKeyPair,
  readRecord,
  RecordType,
  type RelaySession,
} from "@polaris/protocol/relay/party";
import { type Cause, Data, Effect, Exit, Predicate, Queue, Schema, Scope, Stream } from "effect";
import { RpcSerialization } from "effect/rpc";
import type { ExitEncoded, FromServerEncoded } from "effect/rpc/RpcMessage";
import type { SessionSocket } from "../../../../packages/client/src/relay/session.ts";
import type { PeerListener } from "../../../../packages/client/src/relay/socket.ts";
import type { WebHostDescriptor } from "./credentials.ts";

// Load the actual hello lists at runtime: the Daemon uses Bun's Worker and WebSocket, not DOM types.
const transport = new URL("../../../daemon/src/transport/", import.meta.url);

const { TRANSPORT_CAPABILITIES } = Schema.decodeUnknownSync(
  Schema.Struct({ TRANSPORT_CAPABILITIES: Schema.Array(Capability) })
)(await import(new URL("server.ts", transport).href));

const { daemonCapabilities } = Schema.decodeUnknownSync(
  Schema.Struct({ daemonCapabilities: Schema.Array(Capability) })
)(await import(new URL("serve.ts", transport).href));

/** What a production Daemon announces in its hello. */
export const announced = [...TRANSPORT_CAPABILITIES, ...daemonCapabilities];

const PingMessage = Schema.Struct({ _tag: Schema.Literal("Ping") });

const RequestMessage = Schema.Struct({
  _tag: Schema.Literal("Request"),
  id: Schema.Union([Schema.String, Schema.Number]),
  tag: Schema.String,
  payload: Schema.optional(Schema.Unknown),
});

const WireMessage = Schema.Union([
  PingMessage,
  RequestMessage,
  Schema.Struct({ _tag: Schema.String }),
]);

const decodeWireMessage = Schema.decodeUnknownSync(Schema.fromJsonString(WireMessage));

const isRequestMessage = Schema.is(RequestMessage);

const serialization = RpcSerialization.json.makeUnsafe();

const encodeJson = (message: FromServerEncoded): string => {
  const encoded = serialization.encode(message);

  if (!Predicate.isString(encoded)) throw new Error("expected JSON string");

  return encoded;
};

const { Exit: ResponseExit, Chunk: ResponseChunk, Pong } = Data.taggedEnum<FromServerEncoded>();

type RpcExit = ExitEncoded<unknown, unknown>;

const { Success, Failure } = Data.taggedEnum<RpcExit>();

const { Fail } = Data.taggedEnum<Extract<RpcExit, { _tag: "Failure" }>["cause"][number]>();

type Pipe = Queue.Queue<Uint8Array, TransportError | Cause.Done>;

export interface HostRequest {
  readonly id: string | number;
  readonly tag: string;
  readonly payload: unknown;
  readonly wire: Wire;
}

export interface FakeHostOptions {
  readonly hostId?: string | undefined;
  readonly key?: string | undefined;
  readonly label?: string | undefined;
  readonly protocolVersion?: number | undefined;
  readonly omitWebAccess?: boolean;
  readonly onRequest?: ((request: HostRequest) => Promise<void> | void) | undefined;
}

/** Polls until `ready` holds. The deadline only decides how long a hang takes to fail. */
export const waitFor = async (ready: () => boolean): Promise<void> => {
  const deadline = Date.now() + 12_000;

  while (!ready()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for condition");
    await Bun.sleep(5);
  }
};

const tagKey = (tag: Uint8Array) => Buffer.from(tag).toString("hex");

export const encodeOk = <T>(id: string | number, value: T): string =>
  encodeJson(ResponseExit({ requestId: id, exit: Success({ value }) }));

export const encodeRefusal = (id: string | number, what: string): string => {
  const error = Schema.encodeSync(Schema.toCodecJson(NotGranted))(
    new NotGranted({ what, needed: null })
  );

  return encodeJson(ResponseExit({ requestId: id, exit: Failure({ cause: [Fail({ error })] }) }));
};

export const encodeChunk = (
  id: string | number,
  values: readonly [unknown, ...Array<unknown>]
): string => encodeJson(ResponseChunk({ requestId: id, values }));

export class FakeRelayHost implements SessionSocket {
  readonly isReady = true;
  lastError = "";
  private heard = 0;
  private readonly hostKeys = generateStaticKeyPair();
  private readonly listeners = new Set<PeerListener>();
  private readonly sessions = new Map<
    string,
    { session: RelaySession; inbox: Pipe; wire: Wire; scope: Scope.Closeable }
  >();

  readonly recordedRequests: Array<{ readonly tag: string; readonly payload: unknown }> = [];
  readonly inits: Array<{ key: Uint8Array; payload: Uint8Array }> = [];
  readonly handshakes: Array<string> = [];
  private activeHostWire: Wire | null = null;
  private readonly options: FakeHostOptions;

  constructor(options: FakeHostOptions = {}) {
    this.options = options;
  }

  async descriptor(): Promise<WebHostDescriptor> {
    const address = await relayAddress(this.hostKeys.publicKey);
    const hostId = this.options.hostId ?? "host-test-1";

    return {
      hostId,
      key: this.options.key ?? hostId,
      label: this.options.label ?? "Test Studio",
      relayUrl: "wss://relay.test.local/v1",
      hostAddress: address,
      hostNoiseKey: toBase64Url(this.hostKeys.publicKey),
    };
  }

  get heardMark(): number {
    return this.heard;
  }

  start(): void {}

  isOnline(): boolean {
    return true;
  }

  changed(): Promise<void> {
    return new Promise(() => {});
  }

  heardSince(mark: number): boolean {
    return this.heard > mark;
  }

  suspect(): void {}

  listen(_peer: RelayAddress, listener: PeerListener): () => void {
    this.listeners.add(listener);

    return () => {
      this.listeners.delete(listener);
    };
  }

  async send(_peer: RelayAddress, records: ReadonlyArray<Uint8Array>): Promise<boolean> {
    for (const record of records) this.receive(record);

    return true;
  }

  /** Simulates a relay drop so the Client's Connection State reconnects and resumes feeds. */
  dropConnection(reason = "simulated relay drop"): void {
    for (const entry of this.sessions.values()) {
      Queue.endUnsafe(entry.inbox);
      void Effect.runPromise(Scope.close(entry.scope, Exit.void));
    }

    this.sessions.clear();
    this.activeHostWire = null;

    for (const listener of Array.from(this.listeners)) listener.lost(reason);
  }

  /** Sends a stream chunk on the most recently established session's Wire. */
  async sendChunk(
    id: string | number,
    values: readonly [unknown, ...Array<unknown>]
  ): Promise<void> {
    const wire = this.activeHostWire;

    if (wire === null) throw new Error("no active Host Wire");
    await Effect.runPromise(wire.sendJson(encodeChunk(id, values)));
  }

  async close(): Promise<void> {
    this.dropConnection("closed");
    this.listeners.clear();
  }

  private deliver(record: Uint8Array): void {
    this.heard++;

    for (const listener of Array.from(this.listeners)) listener.record(record);
  }

  private receive(record: Uint8Array): void {
    const { type, tag } = readRecord(record);
    const key = tagKey(tag);

    if (type === RecordType.Init) {
      const { session, reply } = acceptHandshake(this.hostKeys, record, (device, payload) => {
        this.inits.push({ key: device, payload });

        return true;
      });

      this.handshakes.push(key);
      this.attachSession(key, session);
      queueMicrotask(() => this.deliver(reply));

      return;
    }

    const entry = this.sessions.get(key);

    if (entry === undefined) return;
    Queue.offerUnsafe(entry.inbox, entry.session.open(record));
  }

  private attachSession(key: string, session: RelaySession): void {
    const scope = Effect.runSync(Scope.make());
    const inbox = Effect.runSync(Queue.unbounded<Uint8Array, TransportError | Cause.Done>());

    const transport: ByteTransport = {
      incoming: Stream.fromQueue(inbox),
      write: (bytes) =>
        Effect.sync(() => {
          for (const sealed of session.seal(bytes)) this.deliver(sealed);
        }),
      close: Effect.sync(() => {
        Queue.endUnsafe(inbox);
      }),
    };

    const wire = Effect.runSync(
      Scope.provide(scope)(
        makeWire(
          transport,
          (text) =>
            Effect.sync(() => {
              // Fork off the reader fiber so handlers awaiting `wire.takeBlob` don't stall frame reads.
              void this.handleWireMessage(wire, text);
            }),
          { blobIdPrefix: "h" }
        )
      )
    );

    this.activeHostWire = wire;
    this.sessions.set(key, { session, inbox, wire, scope });
  }

  private async handleWireMessage(wire: Wire, text: string): Promise<void> {
    const message = decodeWireMessage(text);

    if (Predicate.isTagged(message, "Ping")) {
      await Effect.runPromise(wire.sendJson(encodeJson(Pong())));

      return;
    }

    if (!isRequestMessage(message)) return;

    const { id } = message;

    this.recordedRequests.push({ tag: message.tag, payload: message.payload });

    if (message.tag === "hello") {
      const hostId = HostId.make(this.options.hostId ?? "host-test-1");

      const encodedHello = Schema.encodeSync(Schema.toCodecJson(Hello.successSchema))({
        protocolVersion: this.options.protocolVersion ?? PROTOCOL_VERSION,
        host: new HostInfo({
          hostId,
          hostname: this.options.label ?? "Test Studio",
          platform: "darwin-arm64",
          daemonVersion: "0.14.0",
          homeDir: "/Users/dev",
          startedAt: "2026-12-16T10:00:00.000Z",
        }),
        capabilities: this.options.omitWebAccess
          ? announced.filter((capability) => capability !== "web-app-access")
          : announced,
      });

      await Effect.runPromise(wire.sendJson(encodeOk(id, encodedHello)));

      return;
    }

    await this.options.onRequest?.({
      id,
      tag: message.tag,
      payload: message.payload,
      wire,
    });
  }
}
