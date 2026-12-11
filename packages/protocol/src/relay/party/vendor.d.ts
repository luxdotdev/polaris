/** The parts of noise-handshake and sodium-universal the relay party uses; neither ships types. */
declare module "noise-handshake" {
  export interface NoiseKeyPair {
    readonly publicKey: Uint8Array;
    readonly secretKey: Uint8Array;
  }

  export default class Noise {
    constructor(pattern: "IK", initiator: boolean, staticKeyPair?: NoiseKeyPair);
    readonly s: NoiseKeyPair;
    readonly complete: boolean;
    readonly rs: Uint8Array | null;
    readonly tx: Uint8Array;
    readonly rx: Uint8Array;
    readonly hash: Uint8Array;
    /** The pending handshake's ephemeral pair, chaining key and cipher key; null once it is over. */
    e: NoiseKeyPair | null;
    chainingKey: Uint8Array | null;
    key: Uint8Array | null;
    initialise(prologue: Uint8Array, remoteStatic?: Uint8Array): void;
    send(payload?: Uint8Array): Uint8Array;
    recv(message: Uint8Array): Uint8Array;
  }
}

declare module "noise-handshake/cipher" {
  export default class CipherState {
    constructor(key: Uint8Array);
    encrypt(plaintext: Uint8Array, ad?: Uint8Array): Uint8Array;
    decrypt(ciphertext: Uint8Array, ad?: Uint8Array): Uint8Array;
    readonly nonce: number;
  }
}

declare module "noise-handshake/symmetric-state" {
  import type { NoiseKeyPair } from "noise-handshake";

  export default class SymmetricState {
    constructor();
    readonly digest: Uint8Array;
    chainingKey: Uint8Array | null;
    /** The cipher key of the handshake so far; null before the first MixKey. */
    key: Uint8Array | null;
    mixHash(data: Uint8Array): void;
    /** MixKey over the X25519 of `remoteKey` and `localKey`'s secret. */
    mixKey(remoteKey: Uint8Array, localKey: NoiseKeyPair): void;
    /** Called by every MixKey with the new cipher key, after the chaining key is replaced. */
    initialiseKey(key: Uint8Array): void;
    /** MixKey over `key` as it is. */
    mixKeyNormal(key: Uint8Array): void;
    encryptAndHash(plaintext: Uint8Array): Uint8Array;
    decryptAndHash(ciphertext: Uint8Array): Uint8Array;
    getHandshakeHash(): Uint8Array;
    split(): [Uint8Array, Uint8Array];
    _clear(): void;
  }
}

declare module "noise-handshake/dh" {
  import type { NoiseKeyPair } from "noise-handshake";

  export function generateKeyPair(secretKey?: Uint8Array): NoiseKeyPair;
  /** The X25519 shared secret, in a new buffer. */
  export function dh(publicKey: Uint8Array, local: NoiseKeyPair): Uint8Array;

  const curve: { generateKeyPair: typeof generateKeyPair; dh: typeof dh };
  export default curve;
}

declare module "sodium-universal" {
  export const crypto_sign_PUBLICKEYBYTES: number;
  export const crypto_sign_SECRETKEYBYTES: number;
  export const crypto_sign_BYTES: number;
  export function crypto_sign_keypair(publicKey: Uint8Array, secretKey: Uint8Array): void;
  export function crypto_sign_detached(
    signature: Uint8Array,
    message: Uint8Array,
    secretKey: Uint8Array
  ): void;
  export function randombytes_buf(buffer: Uint8Array): void;
  export const crypto_sign_SEEDBYTES: number;
  export function crypto_sign_seed_keypair(
    publicKey: Uint8Array,
    secretKey: Uint8Array,
    seed: Uint8Array
  ): void;
  export function crypto_generichash(output: Uint8Array, input: Uint8Array, key?: Uint8Array): void;
}
