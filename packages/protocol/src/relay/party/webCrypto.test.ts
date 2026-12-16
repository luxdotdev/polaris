import { expect, test } from "bun:test";
import { beginWithDh, InitiatorWithRandomness, type StaticDh } from "./handshake.ts";
import { staticKeyPairFromSecret } from "./record.ts";
import vector from "./vectors/ikhfs-mlkem768.json";

const bytes = (hex: string) => Uint8Array.from(Buffer.from(hex, "hex"));

test("WebCrypto and raw X25519 give the same IK transcript and both transport keys", async () => {
  const raw = staticKeyPairFromSecret(bytes(vector.deviceStatic));
  const host = staticKeyPairFromSecret(bytes(vector.hostStatic)).publicKey;

  const secret = await crypto.subtle.importKey(
    "jwk",
    {
      kty: "OKP",
      crv: "X25519",
      d: Buffer.from(raw.secretKey).toString("base64url"),
      x: Buffer.from(raw.publicKey).toString("base64url"),
    },
    "X25519",
    false,
    ["deriveBits"]
  );

  const key: StaticDh = {
    publicKey: raw.publicKey,
    derive: async (peer) => {
      const remote = await crypto.subtle.importKey(
        "raw",
        Uint8Array.from(peer),
        "X25519",
        false,
        []
      );

      return new Uint8Array(
        await crypto.subtle.deriveBits({ name: "X25519", public: remote }, secret, 256)
      );
    },
  };

  const fixed = {
    tag: bytes(vector.tag),
    ephemeralSecret: bytes(vector.deviceEphemeral),
    kemSeed: bytes(vector.kemSeed),
  };

  const sync = new InitiatorWithRandomness(raw, host, bytes(vector.initPayload), fixed);
  const asyncDh = await beginWithDh(key, host, bytes(vector.initPayload), fixed);
  expect(asyncDh.init).toEqual(sync.init);
  const a = sync.finish(bytes(vector.reply));
  const b = await asyncDh.finish(bytes(vector.reply));
  expect(b.handshakeHash).toEqual(a.handshakeHash);

  for (const message of vector.deviceToHost)
    expect(b.seal(bytes(message.plaintext))).toEqual(a.seal(bytes(message.plaintext)));

  for (const message of vector.hostToDevice)
    expect(b.open(bytes(message.record))).toEqual(a.open(bytes(message.record)));
});
