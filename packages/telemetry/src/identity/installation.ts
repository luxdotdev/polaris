import { ed25519 } from "@noble/curves/ed25519.js";
import { sha3_256 } from "@noble/hashes/sha3.js";
import { bytesToHex, concatBytes } from "@noble/hashes/utils.js";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { Schema } from "effect";
import { INSTALLATION_POW_DIFFICULTY_BITS } from "./difficulty.ts";
import { type ProofOfWorkResume, solveProofOfWork, verifyProofOfWork } from "./proofOfWork.ts";
import {
  InstallationId,
  InstallationIdentityPublic,
  type InstallationKeyPair,
  type InstallationPublicKeys,
} from "./wire.ts";

const ID_CONTEXT = new TextEncoder().encode("polaris.telemetry.installation-id.v1\0");

const decodeIdentity = Schema.decodeUnknownSync(InstallationIdentityPublic, {
  onExcessProperty: "error",
});

const decodeBase64Url = Schema.decodeUnknownSync(Schema.Uint8ArrayFromBase64Url);

export const encodeBase64Url = Schema.encodeSync(Schema.Uint8ArrayFromBase64Url);

export const decodeCanonicalBytes = (value: string, size: number | undefined): Uint8Array => {
  const bytes = decodeBase64Url(value);

  if (bytes.length !== size || encodeBase64Url(bytes) !== value) {
    throw new Error("Invalid canonical telemetry key or signature encoding");
  }

  return bytes;
};

export const decodePublicKeys = (keys: InstallationPublicKeys) => ({
  ed25519: decodeCanonicalBytes(keys.ed25519, ed25519.lengths.publicKey),
  mlDsa44: decodeCanonicalBytes(keys.mlDsa44, ml_dsa44.lengths.publicKey),
});

const installationIdFromBytes = (publicKeys: Uint8Array): InstallationId =>
  InstallationId.make(bytesToHex(sha3_256(concatBytes(ID_CONTEXT, publicKeys)).subarray(0, 16)));

/** Recompute the self-certifying Installation ID from canonical public keys. */
export const installationIdOf = (publicKeys: InstallationPublicKeys): InstallationId => {
  const keys = decodePublicKeys(publicKeys);

  return installationIdFromBytes(concatBytes(keys.ed25519, keys.mlDsa44));
};

export const generateInstallationIdentity = async (): Promise<InstallationKeyPair> => {
  const ed = ed25519.keygen();
  const pq = ml_dsa44.keygen();
  const publicBytes = concatBytes(ed.publicKey, pq.publicKey);

  const pow = await solveProofOfWork(publicBytes);

  return {
    installationId: installationIdFromBytes(publicBytes),
    publicKeys: { ed25519: encodeBase64Url(ed.publicKey), mlDsa44: encodeBase64Url(pq.publicKey) },
    secretKeys: { ed25519: ed.secretKey, mlDsa44: pq.secretKey },
    pow,
  };
};

/** Drop local secret material before registration or upload. */
export const toInstallationIdentityPublic = (
  keyPair: InstallationKeyPair
): InstallationIdentityPublic => ({
  installationId: keyPair.installationId,
  publicKeys: keyPair.publicKeys,
  pow: keyPair.pow,
});

/** Solve a higher registration target without changing the saved identity or its v1 proof. */
export const solveRegistrationProof = (
  publicKeys: InstallationPublicKeys,
  difficultyBits: number,
  signal: AbortSignal,
  resume?: ProofOfWorkResume
) => {
  const keys = decodePublicKeys(publicKeys);

  return solveProofOfWork(
    concatBytes(keys.ed25519, keys.mlDsa44),
    difficultyBits,
    signal,
    undefined,
    resume
  );
};

/** Validate the ID and proof. Registration must also check its server-side network target. */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- This identity boundary decodes untrusted input before use.
export const verifyIdentity = (input: unknown, options?: { registration: boolean }): boolean => {
  try {
    const identity = decodeIdentity(input);
    const keys = decodePublicKeys(identity.publicKeys);
    const publicBytes = concatBytes(keys.ed25519, keys.mlDsa44);

    return (
      (options?.registration === true ||
        identity.pow.difficultyBits === INSTALLATION_POW_DIFFICULTY_BITS) &&
      identity.installationId === installationIdFromBytes(publicBytes) &&
      verifyProofOfWork(publicBytes, identity.pow)
    );
  } catch {
    return false;
  }
};
