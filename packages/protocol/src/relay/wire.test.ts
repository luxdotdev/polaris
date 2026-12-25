import { describe, expect, test } from "bun:test";
import { Option } from "effect";
import {
  generateRelayIdentity,
  proveRelayKey,
  proveToRelay,
  type RelayIdentity,
} from "./party/identity.ts";
import {
  authMessage,
  BOUND_NONCE_PREFIX,
  boundAuthMessage,
  decodeClientControl,
  decodeDataFrame,
  decodeNonce,
  encodeDataFrame,
  fromBase64Url,
  NONCE_BYTES,
  RELAY_WIRE_VERSION,
  RelayOp,
  secureRelayUrl,
  toBase64Url,
  verifyEd25519,
} from "./wire.ts";

const toHex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");

const fromHex = (text: string): Uint8Array => Uint8Array.from(Buffer.from(text, "hex"));

const ED25519_L = BigInt("0x1000000000000000000000000000000014def9dea2f79cd65812631a5cf5d3ed");

const P_MINUS = (n: number): string => `${(0xed - n).toString(16)}${"ff".repeat(30)}7f`;

/** Small-order encodings, canonical and not, each also with the sign bit set. */
const SMALL_ORDER_KEYS = [
  `00${"00".repeat(31)}`,
  `01${"00".repeat(31)}`,
  "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05",
  "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a",
  P_MINUS(1),
  P_MINUS(0),
  P_MINUS(-1),
].flatMap((text) => {
  const key = fromHex(text);
  const signed = key.slice();
  signed[31] = (signed[31] ?? 0) | 0x80;

  return [key, signed];
});

const webCryptoVerify = async (key: Uint8Array, message: Uint8Array, sig: Uint8Array) =>
  crypto.subtle.verify(
    "Ed25519",
    await crypto.subtle.importKey("raw", new Uint8Array(key), { name: "Ed25519" }, false, [
      "verify",
    ]),
    new Uint8Array(sig),
    new Uint8Array(message)
  );

const littleEndian = (bytes: Uint8Array): bigint =>
  bytes.reduceRight((acc, byte) => (acc << 8n) | BigInt(byte), 0n);

const sha512 = async (...parts: Uint8Array[]): Promise<Uint8Array> =>
  new Uint8Array(await crypto.subtle.digest("SHA-512", Buffer.concat(parts)));

/** A signature with a chosen R that plain verification accepts: S = k·a, so [S]B = R + [k]A when R is the identity. */
const signWithR = async (
  identity: RelayIdentity,
  r: Uint8Array,
  message: Uint8Array
): Promise<Uint8Array> => {
  const scalar = (await sha512(identity.secretKey.subarray(0, 32))).slice(0, 32);
  scalar[0] = (scalar[0] ?? 0) & 248;
  scalar[31] = ((scalar[31] ?? 0) & 127) | 64;
  const k = littleEndian(await sha512(r, identity.publicKey, message)) % ED25519_L;
  let s = (k * littleEndian(scalar)) % ED25519_L;
  const sig = new Uint8Array(64);
  sig.set(r, 0);

  for (let i = 32; i < 64; i++, s >>= 8n) sig[i] = Number(s & 0xffn);

  return sig;
};

describe("relay wire", () => {
  test("a party's libsodium proof verifies under the relay's WebCrypto, for that nonce and role only", async () => {
    const identity = generateRelayIdentity();
    const nonce = crypto.getRandomValues(new Uint8Array(32));
    const proof = proveRelayKey(identity, nonce, "host");

    expect(await verifyEd25519(identity.publicKey, authMessage(nonce, "host"), proof)).toBe(true);
    expect(await verifyEd25519(identity.publicKey, authMessage(nonce, "device"), proof)).toBe(
      false
    );
    const otherNonce = crypto.getRandomValues(new Uint8Array(32));
    expect(await verifyEd25519(identity.publicKey, authMessage(otherNonce, "host"), proof)).toBe(
      false
    );
    const stranger = generateRelayIdentity().publicKey;
    expect(await verifyEd25519(stranger, authMessage(nonce, "host"), proof)).toBe(false);
  });

  test("a proof for a relay that asks for bound ones verifies for the dialled origin only", async () => {
    const identity = generateRelayIdentity();
    const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
    nonce.set(BOUND_NONCE_PREFIX);
    const url = "wss://Relay.Example.com:443/v1";
    const { sig, relay } = Option.getOrThrow(proveToRelay(identity, nonce, "device", url));
    const signature = Option.getOrThrow(fromBase64Url(sig));

    const verifies = (message: Uint8Array) => verifyEd25519(identity.publicKey, message, signature);

    expect(relay).toBe("wss://relay.example.com");
    expect(await verifies(boundAuthMessage(nonce, "device", "wss://relay.example.com"))).toBe(true);
    expect(await verifies(boundAuthMessage(nonce, "device", "wss://evil.example.com"))).toBe(false);
    expect(await verifies(boundAuthMessage(nonce, "host", "wss://relay.example.com"))).toBe(false);
    expect(await verifies(authMessage(nonce, "device"))).toBe(false);
  });

  test("a party told to refuse unbound proofs signs only a nonce that asks for a bound one", () => {
    const identity = generateRelayIdentity();
    const url = "wss://relay.example.com/v1";
    const unasked = new Uint8Array(NONCE_BYTES).fill(7);
    const asked = Uint8Array.from([...BOUND_NONCE_PREFIX, ...unasked.subarray(8)]);

    expect(Option.isNone(proveToRelay(identity, unasked, "device", url, "refuse"))).toBe(true);
    expect(Option.isSome(proveToRelay(identity, unasked, "device", url, "sign"))).toBe(true);
    expect(Option.getOrThrow(proveToRelay(identity, asked, "device", url, "refuse")).relay).toBe(
      "wss://relay.example.com"
    );
  });

  test.each([0, 31, 33, 64])("a nonce of %d bytes is not one to sign", (length) => {
    expect(Option.isNone(decodeNonce(toBase64Url(new Uint8Array(length))))).toBe(true);
  });

  test("a garbage key or signature is a failed proof, not a throw", async () => {
    const message = authMessage(new Uint8Array(32), "device");

    expect(await verifyEd25519(new Uint8Array(32), message, new Uint8Array(64))).toBe(false);
    expect(await verifyEd25519(new Uint8Array(5), message, new Uint8Array(64))).toBe(false);
  });

  test("a small-order key or R is refused, as the relay's verify_strict does (ENG-1465)", async () => {
    const message = authMessage(new Uint8Array(32), "device");
    const identityPoint = Uint8Array.from([1, ...Array<number>(31).fill(0)]);
    const forged = new Uint8Array(64);
    forged.set(identityPoint, 0);

    expect(await webCryptoVerify(identityPoint, message, forged)).toBe(true);

    for (const key of SMALL_ORDER_KEYS) {
      const sig = new Uint8Array(64);
      sig.set(key, 0);
      expect(await verifyEd25519(key, message, sig), toHex(key)).toBe(false);
    }

    const honest = generateRelayIdentity();
    const identityR = await signWithR(honest, identityPoint, message);
    expect(await webCryptoVerify(honest.publicKey, message, identityR)).toBe(true);
    expect(await verifyEd25519(honest.publicKey, message, identityR)).toBe(false);
  });

  test("data frames round-trip and reject bad headers", () => {
    const payload = new Uint8Array([9, 8, 7]);
    const frame = encodeDataFrame(RelayOp.Forward, "AAAAAAAAAAAAAAAAAAAAAA", payload);
    const decoded = Option.getOrThrow(decodeDataFrame(frame));

    expect(decoded.peer).toBe("AAAAAAAAAAAAAAAAAAAAAA");
    expect([...decoded.payload]).toEqual([9, 8, 7]);

    const otherVersion = frame.slice();
    otherVersion[0] = RELAY_WIRE_VERSION + 1;
    expect(Option.isNone(decodeDataFrame(otherVersion))).toBe(true);
    expect(Option.isNone(decodeDataFrame(frame.subarray(0, 10)))).toBe(true);
    expect(Option.isNone(decodeDataFrame(new Uint8Array([1, 1, 0])))).toBe(true);
  });

  test("control decoding refuses unknown messages and malformed addresses", () => {
    expect(Option.isSome(decodeClientControl('{"t":"peers","peers":[]}'))).toBe(true);
    expect(Option.isNone(decodeClientControl('{"t":"peers","peers":["../etc"]}'))).toBe(true);
    expect(Option.isNone(decodeClientControl('{"t":"ready","address":"x"}'))).toBe(true);
    expect(Option.isNone(decodeClientControl("not json"))).toBe(true);
  });
});

test.each([
  "wss://user:password@relay.example/v1",
  "wss://@relay.example/v1",
  "wss://relay.example/ path",
  "wss://relay.example/\tpath",
  "wss://relay.example/\\path",
  "ws://localhost/path\\",
  "ws://user@127.0.0.1/v1",
])("doesn't accept an ambiguous relay address (V-543): %j", (url) => {
  expect(secureRelayUrl(url)).toBe(false);
});

test.each(["wss://relay.example/v1", "ws://localhost:8080/v1", "ws://[::1]/v1"])(
  "accepts an unambiguous relay address: %s",
  (url) => expect(secureRelayUrl(url)).toBe(true)
);
