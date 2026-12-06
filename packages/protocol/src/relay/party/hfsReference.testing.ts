/**
 * A second implementation of the relay handshake (ADR 0127, Verification 2), written from the
 * Noise specification (revision 34) and the hfs extension (revision 1) on @noble primitives.
 * It shares no code with hfs.ts or noise-handshake; only ML-KEM is the same library.
 */
import { chacha20poly1305 } from "@noble/ciphers/chacha.js";
import { x25519 } from "@noble/curves/ed25519.js";
import { blake2b } from "@noble/hashes/blake2.js";
import { hmac } from "@noble/hashes/hmac.js";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";

export interface ReferenceInput {
  readonly prologue: Uint8Array;
  readonly tag: Uint8Array;
  readonly deviceStatic: Uint8Array;
  readonly hostStatic: Uint8Array;
  readonly deviceEphemeral: Uint8Array;
  readonly hostEphemeral: Uint8Array;
  readonly kemSeed: Uint8Array;
  readonly kemMessage: Uint8Array;
  readonly initPayload: Uint8Array;
}

/** A deliberate fault, to show that an input counts towards the transport keys. */
export type ReferenceFault = "none" | "zero-kem-secret" | "zero-es" | "zero-ee";

export interface ReferenceOutput {
  readonly init: Uint8Array;
  readonly reply: Uint8Array;
  readonly handshakeHash: Uint8Array;
  readonly deviceToHostKey: Uint8Array;
  readonly hostToDeviceKey: Uint8Array;
}

const NAME = "Noise_IKhfs_25519+MLKEM768_ChaChaPoly_BLAKE2b";

const HASHLEN = 64;

const bytes = (...parts: ReadonlyArray<Uint8Array>): Uint8Array =>
  Uint8Array.from(parts.flatMap((part) => [...part]));

const hash = (data: Uint8Array): Uint8Array => blake2b(data, { dkLen: HASHLEN });

/** Noise 4.3: HKDF with two outputs over HMAC-HASH. */
const hkdf2 = (chainingKey: Uint8Array, input: Uint8Array): [Uint8Array, Uint8Array] => {
  const tempKey = hmac(blake2b, chainingKey, input);
  const first = hmac(blake2b, tempKey, Uint8Array.of(1));

  return [first, hmac(blake2b, tempKey, bytes(first, Uint8Array.of(2)))];
};

/** Noise 12.3: the 96-bit nonce is 32 zero bits, then `n` as 64 bits little-endian. */
const nonce = (n: number): Uint8Array => {
  const out = new Uint8Array(12);
  new DataView(out.buffer).setBigUint64(4, BigInt(n), true);

  return out;
};

/** Seals one data record of the channel: `type 3 ‖ tag ‖ AEAD`, with `type ‖ tag` as AD. */
export const referenceRecord = (
  key: Uint8Array,
  n: number,
  tag: Uint8Array,
  plaintext: Uint8Array
): Uint8Array => {
  const header = bytes(Uint8Array.of(3), tag);

  return bytes(header, chacha20poly1305(key, nonce(n), header).encrypt(plaintext));
};

/** Noise 5.2's SymmetricState, as mutable locals of one handshake. */
const symmetricState = () => {
  let h = bytes(new TextEncoder().encode(NAME), new Uint8Array(HASHLEN - NAME.length));
  let ck = h;
  let k: Uint8Array | null = null;
  let n = 0;

  const mixHash = (data: Uint8Array) => {
    h = hash(bytes(h, data));
  };

  return {
    mixHash,
    mixKey: (input: Uint8Array) => {
      const [nextCk, tempK] = hkdf2(ck, input);
      ck = nextCk;
      k = tempK.subarray(0, 32);
      n = 0;
    },
    encryptAndHash: (plaintext: Uint8Array): Uint8Array => {
      if (k === null) throw new Error("the pattern encrypts only after a key exists");
      const ciphertext = chacha20poly1305(k, nonce(n), h).encrypt(plaintext);
      n += 1;
      mixHash(ciphertext);

      return ciphertext;
    },
    split: (): [Uint8Array, Uint8Array] => {
      const [first, second] = hkdf2(ck, new Uint8Array(0));

      return [first.subarray(0, 32), second.subarray(0, 32)];
    },
    hash: () => h,
  };
};

/**
 *   <- s
 *   -> e, es, e1, s, ss
 *   <- e, ee, ekem1, se
 */
export const referenceHandshake = (
  input: ReferenceInput,
  fault: ReferenceFault = "none"
): ReferenceOutput => {
  const dh = (token: string, secret: Uint8Array, publicKey: Uint8Array): Uint8Array =>
    fault === `zero-${token}` ? new Uint8Array(32) : x25519.getSharedSecret(secret, publicKey);

  const s = x25519.getPublicKey(input.deviceStatic);
  const rs = x25519.getPublicKey(input.hostStatic);
  const e = x25519.getPublicKey(input.deviceEphemeral);
  const re = x25519.getPublicKey(input.hostEphemeral);
  const state = symmetricState();
  state.mixHash(input.prologue);
  state.mixHash(rs);

  state.mixHash(e);
  state.mixKey(dh("es", input.deviceEphemeral, rs));
  const kem = ml_kem768.keygen(input.kemSeed);
  const sealedKey = state.encryptAndHash(kem.publicKey);
  const sealedStatic = state.encryptAndHash(s);
  state.mixKey(dh("ss", input.deviceStatic, rs));

  const init = bytes(
    Uint8Array.of(1),
    input.tag,
    e,
    sealedKey,
    sealedStatic,
    state.encryptAndHash(input.initPayload)
  );

  state.mixHash(re);
  state.mixKey(dh("ee", input.hostEphemeral, e));
  const { cipherText, sharedSecret } = ml_kem768.encapsulate(kem.publicKey, input.kemMessage);
  const sealedCiphertext = state.encryptAndHash(cipherText);
  state.mixKey(fault === "zero-kem-secret" ? new Uint8Array(32) : sharedSecret);
  state.mixKey(dh("se", input.hostEphemeral, s));

  const reply = bytes(
    Uint8Array.of(2),
    input.tag,
    re,
    sealedCiphertext,
    state.encryptAndHash(new Uint8Array(0))
  );

  const [deviceToHostKey, hostToDeviceKey] = state.split();

  return { init, reply, handshakeHash: state.hash(), deviceToHostKey, hostToDeviceKey };
};
