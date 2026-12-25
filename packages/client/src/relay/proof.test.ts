import { afterEach, expect, test } from "bun:test";
import {
  type Auth,
  authMessage,
  BOUND_NONCE_PREFIX,
  boundAuthMessage,
  decodeClientControl,
  encodeControl,
  fromBase64Url,
  toBase64Url,
  type UnboundProofs,
  verifyEd25519,
} from "@polaris/protocol/relay";
import { generateRelayIdentity } from "@polaris/protocol/relay/party";
import { Option, Predicate } from "effect";
import { RelaySocket } from "./socket.ts";

const LIMITS = {
  maxMessageBytes: 1 << 20,
  maxPeers: 64,
  messagesPerSecond: 1_000,
  bytesPerSecond: 1 << 24,
  authTimeoutMs: 5_000,
  idleTimeoutSeconds: 60,
};

const cleanups: Array<() => void> = [];

afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

const bytes = (text: string) => Option.getOrThrow(fromBase64Url(text));

/** What a device dialling a relay does with the challenge `nonce`: its proof, or null when it hangs up. */
const answerTo = async (nonce: Uint8Array, unboundProofs?: UnboundProofs) => {
  const answered = Promise.withResolvers<typeof Auth.Type | null>();

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request, upgrading) =>
      upgrading.upgrade(request) ? undefined : new Response(null, { status: 400 }),
    websocket: {
      open: (ws) =>
        void ws.send(
          encodeControl({ t: "challenge", v: 1, nonce: toBase64Url(nonce), limits: LIMITS })
        ),
      message: (ws, text) => {
        const auth = Option.getOrThrow(decodeClientControl(Predicate.isString(text) ? text : ""));
        answered.resolve(auth.t === "auth" ? auth : null);
        ws.close();
      },
      close: () => answered.resolve(null),
    },
  });

  cleanups.push(() => void server.stop(true));

  const socket = new RelaySocket({
    url: `ws://127.0.0.1:${server.port}/v1`,
    identity: generateRelayIdentity(),
    reconnect: false,
    unboundProofs,
  });

  cleanups.push(() => socket.stop());
  socket.start();

  return { auth: await answered.promise, origin: `ws://127.0.0.1:${server.port}` };
};

test("a device's proof is bound to the relay it dialled when the nonce asks for it", async () => {
  const nonce = crypto.getRandomValues(new Uint8Array(32));
  const unbound = (await answerTo(nonce)).auth!;
  expect(unbound.relay).toBeUndefined();
  expect(
    await verifyEd25519(bytes(unbound.key), authMessage(nonce, "device"), bytes(unbound.sig))
  ).toBe(true);

  nonce.set(BOUND_NONCE_PREFIX);
  const { auth, origin } = await answerTo(nonce);
  const message = boundAuthMessage(nonce, "device", origin);
  expect(auth?.relay).toBe(origin);
  expect(await verifyEd25519(bytes(auth!.key), message, bytes(auth!.sig))).toBe(true);
});

test("a device told to refuse unbound proofs hangs up on a nonce that asks for none", async () => {
  const nonce = new Uint8Array(32).fill(7);
  expect((await answerTo(nonce, "refuse")).auth).toBeNull();

  nonce.set(BOUND_NONCE_PREFIX);
  const { auth, origin } = await answerTo(nonce, "refuse");
  expect(auth?.relay).toBe(origin);
});

test.each([31, 33])("a device's socket signs no nonce of %d bytes", async (length) => {
  expect((await answerTo(new Uint8Array(length))).auth).toBeNull();
});
