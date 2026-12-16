import {
  decodeClientControl,
  encodeControl,
  RelayAddress,
  type RelayControl,
  toBase64Url,
} from "@polaris/protocol/relay";
import { generateRelayIdentity, generateStaticKeyPair } from "@polaris/protocol/relay/party";
import { Option } from "effect";
import { RelayLink } from "./link.ts";

const address = RelayAddress.make("h".repeat(22));

export const browser = RelayAddress.make("b".repeat(22));

class Socket extends EventTarget {
  binaryType: WebSocket["binaryType"] = "arraybuffer";
  readonly bufferedAmount = 0;
  readonly readyState = WebSocket.OPEN;
  readonly frames: Array<{ t: string; peers: readonly RelayAddress[] }> = [];

  send(text: string) {
    const message = Option.getOrThrow(decodeClientControl(text));

    if (message.t === "auth" || message.t === "peers")
      this.frames.push({ t: message.t, peers: message.peers ?? [] });
  }

  receive(frame: RelayControl) {
    this.dispatchEvent(new MessageEvent("message", { data: encodeControl(frame) }));
  }

  close() {
    this.dispatchEvent(new CloseEvent("close", { code: 1000 }));
  }
}

/** The relay controls challenge, ready and disconnect; the Host runs its real socket handlers. */
export const relayFixture = () => {
  let socket = new Socket();
  let next = Promise.withResolvers<void>();
  let peers: readonly RelayAddress[] = [];

  const link = new RelayLink({
    url: "wss://relay.test/v1",
    identity: generateRelayIdentity(),
    noise: generateStaticKeyPair(),
    peers: () => peers,
    admit: () => null,
    serve: () => {},
    onConnectedChange: () => {},
    log: () => {},
    backoff: () => 0,
    socket: () => {
      socket = new Socket();
      next.resolve();

      return socket;
    },
  });

  return {
    challenge: () =>
      socket.receive({
        t: "challenge",
        v: 1,
        nonce: toBase64Url(new Uint8Array(32)),
        limits: {
          maxMessageBytes: 65536,
          maxPeers: 64,
          messagesPerSecond: 100,
          bytesPerSecond: 1000000,
          authTimeoutMs: 5000,
          idleTimeoutSeconds: 60,
        },
      }),
    ready: () => socket.receive({ t: "ready", address }),
    feed: (listed: boolean) => {
      peers = listed ? [browser] : [];
      link.peersChanged();
    },
    reconnect: () => {
      next = Promise.withResolvers<void>();
      socket.close();

      return next.promise;
    },
    frames: () => socket.frames,
    connected: () => link.connected,
    stop: () => link.stop(),
  };
};
