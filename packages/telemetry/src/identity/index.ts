/**
 * Installation ID, SHA3-256 proof-of-work and hybrid Ed25519 + ML-DSA-44 signature
 * contract (ADR 0142, ENG-1382). Cryptographic implementations live beside this file
 * in C2; C1 freezes the wire schemas and interfaces here.
 */
import { TelemetryInstallationId } from "@polaris/protocol";
import { Schema } from "effect";

export const InstallationId = TelemetryInstallationId;

export type InstallationId = TelemetryInstallationId;

/** Unpadded base64url bytes (public keys and detached signatures). */
export const Base64UrlBytes = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,8192}$/));

export type Base64UrlBytes = typeof Base64UrlBytes.Type;

/** SHA3-256 proof-of-work nonce computed when minting an Installation ID. */
export const InstallationProofOfWork = Schema.Struct({
  nonce: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(0),
    Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER)
  ),
  difficultyBits: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 64 })),
});

export type InstallationProofOfWork = typeof InstallationProofOfWork.Type;

/** Hybrid classical + post-quantum public keys (Ed25519 + ML-DSA-44). */
export const InstallationPublicKeys = Schema.Struct({
  ed25519: Base64UrlBytes,
  mlDsa44: Base64UrlBytes,
});

export type InstallationPublicKeys = typeof InstallationPublicKeys.Type;

/** Public identity attached to a signed Telemetry Report envelope. */
export const InstallationIdentityPublic = Schema.Struct({
  installationId: TelemetryInstallationId,
  publicKeys: InstallationPublicKeys,
  pow: InstallationProofOfWork,
});

export type InstallationIdentityPublic = typeof InstallationIdentityPublic.Type;

/** Detached hybrid signatures over canonical report bytes; both must verify. */
export const ReportSignatures = Schema.Struct({
  ed25519: Base64UrlBytes,
  mlDsa44: Base64UrlBytes,
});

export type ReportSignatures = typeof ReportSignatures.Type;

/** Secret material kept only on the Host or Client; never serialized onto the wire. */
export interface InstallationSecretKeys {
  readonly ed25519: Uint8Array;
  readonly mlDsa44: Uint8Array;
}

/** Local key pair and proof-of-work backing one Installation ID. */
export interface InstallationKeyPair {
  readonly installationId: InstallationId;
  readonly publicKeys: InstallationPublicKeys;
  readonly secretKeys: InstallationSecretKeys;
  readonly pow: InstallationProofOfWork;
}

export interface GenerateIdentityOptions {
  readonly difficultyBits?: number;
}

/** Implemented by C2: mints a new Installation ID and hybrid key pair with SHA3-256 PoW. */
export interface TelemetryIdentityGenerator {
  readonly generate: (options?: GenerateIdentityOptions) => Promise<InstallationKeyPair>;
}

/** Implemented by C2: produces both Ed25519 and ML-DSA-44 signatures over canonical bytes. */
export interface TelemetrySigner {
  readonly sign: (payload: Uint8Array, keyPair: InstallationKeyPair) => Promise<ReportSignatures>;
}

/** Implemented by C2: verifies Installation ID hash, PoW difficulty and both signatures. */
export interface TelemetryVerifier {
  readonly verifyIdentity: (
    identity: InstallationIdentityPublic,
    minDifficultyBits?: number
  ) => boolean;
  readonly verifySignatures: (
    payload: Uint8Array,
    identity: InstallationIdentityPublic,
    signatures: ReportSignatures
  ) => boolean;
}
