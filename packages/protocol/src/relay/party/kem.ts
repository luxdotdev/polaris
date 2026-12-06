/**
 * ML-KEM-768 (FIPS 203) for the hybrid relay handshake (ADR 0127), behind three functions so
 * a native backend can replace it per platform. Randomness is always passed in.
 */
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";

export const KEM_SEED_BYTES = 64;

export const KEM_MESSAGE_BYTES = 32;

export const ENCAPSULATION_KEY_BYTES = 1184;

export const KEM_CIPHERTEXT_BYTES = 1088;

export const KEM_SECRET_BYTES = 32;

export interface KemKeyPair {
  readonly encapsulationKey: Uint8Array;
  readonly decapsulationKey: Uint8Array;
}

export interface KemEncapsulation {
  readonly ciphertext: Uint8Array;
  readonly sharedSecret: Uint8Array;
}

export interface Kem {
  /** `ML-KEM.KeyGen_internal(d, z)` from the 64 bytes `d ‖ z`. */
  readonly keygen: (seed: Uint8Array) => KemKeyPair;
  /** `ML-KEM.Encaps_internal(ek, m)`; throws when `ek` fails FIPS 203's input checks. */
  readonly encapsulate: (encapsulationKey: Uint8Array, message: Uint8Array) => KemEncapsulation;
  /** `ML-KEM.Decaps(dk, ct)`: a wrong ciphertext gives another secret, never an error. */
  readonly decapsulate: (ciphertext: Uint8Array, decapsulationKey: Uint8Array) => Uint8Array;
}

/** @noble/post-quantum's ML-KEM-768: pure JS, so the same code on Bun, Electron and Hermes. */
export const mlKem768: Kem = {
  keygen: (seed) => {
    const { publicKey, secretKey } = ml_kem768.keygen(seed);

    return { encapsulationKey: publicKey, decapsulationKey: secretKey };
  },
  encapsulate: (encapsulationKey, message) => {
    const { cipherText, sharedSecret } = ml_kem768.encapsulate(encapsulationKey, message);

    return { ciphertext: cipherText, sharedSecret };
  },
  decapsulate: (ciphertext, decapsulationKey) =>
    ml_kem768.decapsulate(ciphertext, decapsulationKey),
};
