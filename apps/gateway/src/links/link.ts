/**
 * One open Host link (README: The link): the relay socket, the hybrid Noise session the gateway
 * starts with the Host's static key, and an effect/rpc client for `RemoteAgentRpcs` over it.
 * The Host refusing the link, or not being there, is answered at once by the relay's
 * `unreachable`; nothing is retried.
 */
import { connectRpcWith, type RpcConnection } from "@polaris/client/rpc";
import { type ByteTransport, RemoteAgentRpcs, TransportError } from "@polaris/protocol";
import type { RelayAddress } from "@polaris/protocol/relay";
import {
  readRecord,
  RecordType,
  RelayInitiator,
  type RelaySession,
} from "@polaris/protocol/relay/party";
import { Cause, Effect, Exit, Queue, Schema, Scope, Stream } from "effect";
import type { RpcGroup } from "effect/rpc";
import type { LinkKeys } from "../registry/keys.ts";
import { type DialOptions, LinkSocket, RelayDialError, type SocketEnd } from "./socket.ts";

/** How long the Host has to answer the handshake (README: Timeouts). */
export const HANDSHAKE_TIMEOUT_MS = 5_000;

/**
 * `offline`: the relay can't reach the Host, or it does not list this link. `timeout`: no
 * handshake reply in time. `relay`: the relay could not be reached or kept refusing.
 */
export class LinkError extends Schema.TaggedError<LinkError>()("LinkError", {
  reason: Schema.Literals(["offline", "timeout", "relay"]),
  message: Schema.String,
}) {}

export type RemoteAgentConnection = RpcConnection<RpcGroup.Rpcs<typeof RemoteAgentRpcs>>;

export interface LinkTarget {
  readonly relayUrl: string;
  readonly keys: LinkKeys;
  readonly hostAddress: RelayAddress;
  readonly hostNoiseKey: Uint8Array;
}

/** Why an open link ended: idle, the Host's presence, a newer socket, or an error. */
export type LinkEnd = "idle" | "presence" | "replaced" | "error";

export interface HostLink {
  readonly rpc: RemoteAgentConnection;
  /** False once the link ended; a new call opens another. */
  readonly open: () => boolean;
  readonly close: (why: LinkEnd) => void;
  /** Milliseconds the handshake took. */
  readonly handshakeMs: number;
}

const sameTag = (a: Uint8Array, b: Uint8Array) =>
  a.byteLength === b.byteLength && a.every((byte, i) => byte === b[i]);

/** Routes the socket's events to the handshake first, then to the session. */
interface Router {
  record: (record: Uint8Array) => void;
  unreachable: () => void;
  ended: (why: SocketEnd) => void;
}

const handshake = (socket: LinkSocket, target: LinkTarget, router: Router) =>
  new Promise<RelaySession>((resolve, reject) => {
    const initiator = new RelayInitiator(target.keys.noise, target.hostNoiseKey);

    const settle = (outcome: () => void) => {
      clearTimeout(timer);
      router.record = () => {};

      router.unreachable = () => {};

      router.ended = () => {};

      outcome();
    };

    const offline = (message: string) =>
      settle(() => reject(new LinkError({ reason: "offline", message })));

    const timer = setTimeout(
      () =>
        settle(() =>
          reject(new LinkError({ reason: "timeout", message: "no handshake reply in time" }))
        ),
      HANDSHAKE_TIMEOUT_MS
    );

    router.record = (record) => {
      try {
        const { type, tag } = readRecord(record);

        if (type !== RecordType.Reply || !sameTag(tag, initiator.tag)) return;
        const session = initiator.finish(record);
        settle(() => resolve(session));
      } catch {
        offline("the Host's handshake reply failed");
      }
    };

    router.unreachable = () => offline("the relay could not reach the Host");
    router.ended = () => offline("the relay socket ended during the handshake");

    void socket.send([initiator.init]).then((sent) => {
      if (!sent) offline("the relay socket ended during the handshake");
    });
  });

/** The session's bytes as a ByteTransport: sealed for the Host, its records opened. */
const transportOf = (socket: LinkSocket, session: RelaySession, router: Router) =>
  Effect.gen(function* () {
    const queue = yield* Queue.unbounded<Uint8Array, TransportError | Cause.Done>();

    const end = () => Queue.endUnsafe(queue);

    router.record = (record) => {
      try {
        const { type, tag } = readRecord(record);

        if (type !== RecordType.Data || !sameTag(tag, session.tag)) return;
        Queue.offerUnsafe(queue, session.open(record));
      } catch {
        Queue.failCauseUnsafe(
          queue,
          Cause.fail(
            new TransportError({ message: "a record from the Host failed authentication" })
          )
        );
        socket.close();
      }
    };

    return {
      transport: {
        incoming: Stream.fromQueue(queue),
        write: (bytes) =>
          Effect.flatMap(
            Effect.tryPromise({
              try: () => socket.send(session.seal(bytes)),
              catch: (cause) => new TransportError({ message: "sealing failed", cause }),
            }),
            (sent) =>
              sent ? Effect.void : Effect.fail(new TransportError({ message: "the link closed" }))
          ),
        close: Effect.sync(() => socket.close()),
      } satisfies ByteTransport,
      end,
    };
  });

const isDialError = Schema.is(Schema.instanceOf(RelayDialError));

/**
 * Opens a link: dials (retrying a refused upgrade until `dialDeadline`), runs the handshake
 * and starts the RPC client. `onEnd` hears once how an open link ended.
 */
export const openHostLink = async (
  target: LinkTarget,
  dialDeadline: number,
  onEnd: (why: LinkEnd) => void,
  dial: Pick<DialOptions, "backoff" | "gatewayKey">
): Promise<HostLink> => {
  const router: Router = { record: () => {}, unreachable: () => {}, ended: () => {} };

  let socket: LinkSocket;

  try {
    socket = await LinkSocket.dial(
      {
        url: target.relayUrl,
        identity: target.keys.identity,
        host: target.hostAddress,
        deadline: dialDeadline,
        ...dial,
      },
      {
        record: (record) => router.record(record),
        unreachable: () => router.unreachable(),
        ended: (why) => router.ended(why),
      }
    );
  } catch (error) {
    if (isDialError(error)) throw new LinkError({ reason: "relay", message: error.message });
    throw error;
  }

  const started = Date.now();
  let session: RelaySession;

  try {
    session = await handshake(socket, target, router);
  } catch (error) {
    socket.close();
    throw error;
  }

  const handshakeMs = Date.now() - started;

  const scope = Effect.runSync(Scope.make());
  let open = true;

  const { transport, end } = Effect.runSync(transportOf(socket, session, router));

  const close = (why: LinkEnd) => {
    if (!open) return;
    open = false;
    end();
    socket.close();
    void Effect.runPromise(Scope.close(scope, Exit.void));
    onEnd(why);
  };

  router.unreachable = () => close("presence");
  router.ended = (why) => close(why === "closed" ? "error" : why);

  const rpc = await Effect.runPromise(
    connectRpcWith(RemoteAgentRpcs, transport).pipe(Scope.provide(scope))
  );

  return { rpc, open: () => open, close, handshakeMs };
};
