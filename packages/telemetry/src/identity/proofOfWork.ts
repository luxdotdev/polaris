import { type Keccak, sha3_256 } from "@noble/hashes/sha3.js";
import { Schema } from "effect";
import { INSTALLATION_POW_DIFFICULTY_BITS, RegistrationDifficulty } from "./difficulty.ts";
import type { InstallationProofOfWork } from "./wire.ts";

const NONCES_PER_BATCH = 4096;

const ADAPTIVE_NONCES_PER_BATCH = 512;

const REGISTRATION_CONTEXT = new TextEncoder().encode("polaris.telemetry.registration-pow.v1\0");

const isRegistrationDifficulty = Schema.is(RegistrationDifficulty);

const meetsTarget = (digest: Uint8Array, difficultyBits: number): boolean => {
  const bytes = Math.floor(difficultyBits / 8);

  for (let i = 0; i < bytes; i++) {
    if (digest[i] !== 0) return false;
  }

  return (digest[bytes] ?? 0) >>> (8 - (difficultyBits % 8)) === 0;
};

const nonceHasher = (publicKeys: Uint8Array, difficultyBits: number) => {
  // SAFETY: Noble's SHA3-256 factory creates a Keccak instance; CHash erases its concrete type.
  const prefix = sha3_256.create() as Keccak;

  // Keep the original 17-bit preimage; higher registration targets each have their own domain.
  if (difficultyBits !== INSTALLATION_POW_DIFFICULTY_BITS)
    prefix.update(REGISTRATION_CONTEXT).update(Uint8Array.of(difficultyBits));
  prefix.update(publicKeys);

  const bytes = new Uint8Array(8);
  const view = new DataView(bytes.buffer);
  const digest = new Uint8Array(sha3_256.outputLen);

  return (nonce: number) => {
    view.setUint32(0, Math.floor(nonce / 2 ** 32));
    view.setUint32(4, nonce);
    prefix.clone().update(bytes).digestInto(digest);

    return digest;
  };
};

const defaultYieldBatch = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** Where a solve starts, and what hears of the nonces it has ruled out. */
export interface ProofOfWorkResume {
  readonly from: number;
  /** Called after each batch without a valid nonce, never once the solve is cancelled. */
  readonly onProgress: (nextNonce: number) => void;
}

export const solveProofOfWork = async (
  publicKeys: Uint8Array,
  difficultyBits = INSTALLATION_POW_DIFFICULTY_BITS,
  signal?: AbortSignal,
  yieldBatch: () => Promise<void> = defaultYieldBatch,
  resume?: ProofOfWorkResume
): Promise<InstallationProofOfWork> => {
  if (!isRegistrationDifficulty(difficultyBits)) throw new Error("Invalid proof-of-work target");
  signal?.throwIfAborted();

  const hash = nonceHasher(publicKeys, difficultyBits);

  const batch =
    difficultyBits === INSTALLATION_POW_DIFFICULTY_BITS
      ? NONCES_PER_BATCH
      : ADAPTIVE_NONCES_PER_BATCH;

  for (let nonce = resume?.from ?? 0; nonce <= Number.MAX_SAFE_INTEGER; nonce++) {
    if (meetsTarget(hash(nonce), difficultyBits)) return { nonce, difficultyBits };

    // Let the caller's event loop run, including cancellation when consent is withdrawn.
    if ((nonce + 1) % batch === 0) {
      resume?.onProgress(nonce + 1);
      await yieldBatch();
      signal?.throwIfAborted();
    }
  }

  throw new Error("Installation ID proof-of-work nonce space exhausted");
};

export const verifyProofOfWork = (publicKeys: Uint8Array, pow: InstallationProofOfWork): boolean =>
  isRegistrationDifficulty(pow.difficultyBits) &&
  meetsTarget(nonceHasher(publicKeys, pow.difficultyBits)(pow.nonce), pow.difficultyBits);
