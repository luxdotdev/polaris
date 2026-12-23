/**
 * An in-process Polaris Relay for fast tests (apps/relay/README.md is the contract): the key
 * proof, a host's `peers`, `presence`, forwarding between linked parties and `unreachable`. It
 * can refuse upgrades with 429, as the real relay does to an address connecting too fast.
 */
import {
  authMessage,
  decodeClientControl,
  decodeDataFrame,
  encodeControl,
  encodeDataFrame,
  fromBase64Url,
  type RelayAddress,
  relayAddress,
  RelayOp,
  type RelayRole,
  toBase64Url,
  verifyEd25519,
} from "@polaris/protocol/relay";
import type { ServerWebSocket } from "bun";
import { Option, Predicate } from "effect";

interface Party {
  nonce: Uint8Array;
  role: RelayRole | null;
  address: RelayAddress | null;
  peers: ReadonlySet<string>;
}

const LIMITS = {
  maxMessageBytes: 65_611,
  maxPeers: 64,
  messagesPerSecond: 500,
  bytesPerSecond: 8 * 1024 * 1024,
  authTimeoutMs: 10_000,
  idleTimeoutSeconds: 60,
};

export const startFakeRelay = () => {
  const online = new Map<string, ServerWebSocket<Party>>();
  let refuse = 0;
  let refused = 0;
  let upgrades = 0;

  const linked = (a: Party, b: Party) =>
    (a.role === "host" && b.role === "device" && b.address !== null && a.peers.has(b.address)) ||
    (b.role === "host" && a.role === "device" && a.address !== null && b.peers.has(a.address));

  const presence = (party: ServerWebSocket<Party>, isOnline: boolean) => {
    for (const other of online.values())
      if (other !== party && party.data.address !== null && linked(party.data, other.data)) {
        other.send(encodeControl({ t: "presence", peer: party.data.address, online: isOnline }));

        if (isOnline && other.data.address !== null)
          party.send(encodeControl({ t: "presence", peer: other.data.address, online: true }));
      }
  };

  const authenticate = async (ws: ServerWebSocket<Party>, text: string) => {
    const message = Option.getOrNull(decodeClientControl(text));

    if (message === null || message.t !== "auth") return ws.close(4400, "expected auth");
    const key = Option.getOrNull(fromBase64Url(message.key));
    const sig = Option.getOrNull(fromBase64Url(message.sig));

    if (
      key === null ||
      sig === null ||
      !(await verifyEd25519(key, authMessage(ws.data.nonce, message.role), sig))
    )
      return ws.close(4401, "auth failed");
    const address = await relayAddress(key);
    online.get(address)?.close(4409, "replaced");
    ws.data.role = message.role;
    ws.data.address = address;
    ws.data.peers = new Set(message.peers ?? []);
    online.set(address, ws);
    ws.send(encodeControl({ t: "ready", address }));
    presence(ws, true);
  };

  const forward = (ws: ServerWebSocket<Party>, bytes: Uint8Array) => {
    const frame = Option.getOrNull(decodeDataFrame(bytes));

    if (frame === null || ws.data.address === null) return ws.close(4400, "bad frame");
    const target = online.get(frame.peer);

    if (target === undefined || !linked(ws.data, target.data))
      // SAFETY: decodeDataFrame read the peer; the relay answers with it as sent.
      return void ws.send(encodeControl({ t: "unreachable", peer: frame.peer as RelayAddress }));
    target.send(encodeDataFrame(RelayOp.Forward, ws.data.address, frame.payload));
  };

  const server = Bun.serve<Party>({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request, srv) => {
      if (new URL(request.url).pathname !== "/v1")
        return new Response("not found", { status: 404 });

      if (refuse > 0) {
        refuse--;
        refused++;

        return new Response("too many connections", { status: 429 });
      }

      upgrades++;
      const nonce = crypto.getRandomValues(new Uint8Array(32));

      return srv.upgrade(request, { data: { nonce, role: null, address: null, peers: new Set() } })
        ? undefined
        : new Response("upgrade failed", { status: 400 });
    },
    websocket: {
      open: (ws) =>
        void ws.send(
          encodeControl({ t: "challenge", v: 1, nonce: toBase64Url(ws.data.nonce), limits: LIMITS })
        ),
      message: (ws, message) => {
        if (Predicate.isString(message)) {
          if (ws.data.address === null) void authenticate(ws, message);
          else {
            const control = Option.getOrNull(decodeClientControl(message));

            if (control?.t === "peers" && ws.data.role === "host") {
              presence(ws, false);
              ws.data.peers = new Set(control.peers);
              presence(ws, true);
            }
          }
        } else forward(ws, new Uint8Array(message));
      },
      close: (ws) => {
        if (ws.data.address !== null && online.get(ws.data.address) === ws) {
          online.delete(ws.data.address);
          presence(ws, false);
        }
      },
    },
  });

  return {
    url: `ws://127.0.0.1:${server.port}/v1`,
    /** Answers the next `count` upgrades with 429. */
    refuseNext: (count: number) => {
      refuse = count;
    },
    get refused() {
      return refused;
    },
    get upgrades() {
      return upgrades;
    },
    /** Parties connected and proven right now. */
    get connected() {
      return online.size;
    },
    stop: () => server.stop(true),
  };
};

export type FakeRelay = ReturnType<typeof startFakeRelay>;
