/**
 * A Daemon that answers hello and pings over in-memory bytes, and can go silent without closing,
 * as a phone's link does when the app is suspended.
 */
import {
  type ByteTransport,
  makeWire,
  PROTOCOL_VERSION,
  type TransportError,
  type Wire,
} from "@polaris/protocol";
import { type Cause, Effect, Predicate, Queue, Schema, type Scope, Stream } from "effect";
import { constPong } from "effect/rpc/RpcMessage";

const Sent = Schema.fromJsonString(
  Schema.Struct({
    _tag: Schema.String,
    id: Schema.optional(Schema.Union([Schema.String, Schema.Number])),
  })
);

const decodeSent = Schema.decodeUnknownSync(Sent);

const Success = Schema.TaggedStruct("Success", { value: Schema.Json });

const Reply = Schema.TaggedStruct("Exit", {
  requestId: Schema.Union([Schema.String, Schema.Number]),
  exit: Success,
});

const HELLO = {
  host: {
    hostId: "host-a",
    hostname: "pi",
    platform: "linux-arm64",
    daemonVersion: "0.0.0",
    homeDir: "/home/pi",
    startedAt: "2026-01-01T00:00:00.000Z",
  },
  protocolVersion: PROTOCOL_VERSION,
  capabilities: [],
};

export interface FakeDaemon {
  /** One connection's bytes, answered until the Daemon goes silent. */
  readonly open: Effect.Effect<ByteTransport, never, Scope.Scope>;
  /** Nothing gets through any more, and nothing closes. */
  readonly die: () => void;
  /** The Daemon's answers stay on their way until `release`. */
  readonly hold: () => void;
  readonly release: () => void;
  /** How many pings reached the Daemon. */
  readonly pings: () => number;
}

export const fakeDaemon = (): FakeDaemon => {
  const path = { dead: false, held: false, pings: 0 };
  const onTheirWay: Array<() => void> = [];

  return {
    pings: () => path.pings,
    hold: () => {
      path.held = true;
    },
    release: () => {
      path.held = false;

      for (const arrive of onTheirWay.splice(0)) arrive();
    },
    die: () => {
      path.dead = true;
    },
    open: Effect.gen(function* () {
      const toDaemon = yield* Queue.unbounded<Uint8Array, TransportError | Cause.Done>();
      const toPhone = yield* Queue.unbounded<Uint8Array, TransportError | Cause.Done>();

      const side = (inbox: typeof toDaemon, outbox: typeof toDaemon): ByteTransport => ({
        incoming: Stream.fromQueue(inbox),
        write: (bytes) =>
          Effect.sync(() => {
            if (path.dead) return;

            if (path.held && outbox === toPhone)
              onTheirWay.push(() => Queue.offerUnsafe(outbox, bytes));
            else Queue.offerUnsafe(outbox, bytes);
          }),
        close: Effect.sync(() => Queue.endUnsafe(outbox)),
      });

      const daemon: Wire = yield* makeWire(side(toDaemon, toPhone), (text) => {
        const message = decodeSent(text);

        if (Predicate.isTagged(message, "Ping")) path.pings += 1;

        const reply = Predicate.isTagged(message, "Ping")
          ? constPong
          : Reply.make({ requestId: message.id ?? "", exit: Success.make({ value: HELLO }) });

        return Effect.ignore(daemon.sendJson(JSON.stringify(reply)));
      });

      return side(toPhone, toDaemon);
    }),
  };
};
