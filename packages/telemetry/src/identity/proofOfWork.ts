import { type Keccak, sha3_256 } from "@noble/hashes/sha3.js";
import type { InstallationProofOfWork } from "./wire.ts";

/** Protocol v1 target: a SHA3-256 digest with at least 17 leading zero bits. */
export const INSTALLATION_POW_DIFFICULTY_BITS = 17;

const NONCES_PER_BATCH = 4096;

const meetsTarget = (digest: Uint8Array, difficultyBits: number): boolean => {
  const bytes = Math.floor(difficultyBits / 8);

  for (let i = 0; i < bytes; i++) {
    if (digest[i] !== 0) return false;
  }

  return (digest[bytes] ?? 0) >>> (8 - (difficultyBits % 8)) === 0;
};

// SHA3-256(raw Ed25519 key || raw ML-DSA-44 key || uint64-BE nonce).
const nonceHasher = (publicKeys: Uint8Array) => {
  // SAFETY: Noble's SHA3-256 factory creates a Keccak instance; CHash erases its concrete type.
  const prefix = sha3_256.create().update(publicKeys) as Keccak;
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

export const solveProofOfWork = async (
  publicKeys: Uint8Array,
  difficultyBits: number
): Promise<InstallationProofOfWork> => {
  if (
    !Number.isInteger(difficultyBits) ||
    difficultyBits < 0 ||
    difficultyBits > INSTALLATION_POW_DIFFICULTY_BITS
  ) {
    throw new RangeError("Invalid Installation ID proof-of-work difficulty");
  }

  const hash = nonceHasher(publicKeys);

  for (let nonce = 0; nonce <= Number.MAX_SAFE_INTEGER; nonce++) {
    if (meetsTarget(hash(nonce), difficultyBits)) return { nonce, difficultyBits };

    // Let the caller's event loop run during first-time setup or reset.
    if ((nonce + 1) % NONCES_PER_BATCH === 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }

  throw new Error("Installation ID proof-of-work nonce space exhausted");
};

export const verifyProofOfWork = (publicKeys: Uint8Array, pow: InstallationProofOfWork): boolean =>
  pow.difficultyBits === INSTALLATION_POW_DIFFICULTY_BITS &&
  meetsTarget(nonceHasher(publicKeys)(pow.nonce), INSTALLATION_POW_DIFFICULTY_BITS);
