import { TelemetryInstallationId } from "@polaris/protocol";
import { Schema } from "effect";

export const InstallationId = TelemetryInstallationId;

export type InstallationId = TelemetryInstallationId;

/** Unpadded base64url bytes (public keys and detached signatures). */
export const Base64UrlBytes = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,8192}$/));

export type Base64UrlBytes = typeof Base64UrlBytes.Type;

const fixedBase64UrlBytes = (bytes: number) => {
  const chars = Math.ceil((bytes * 4) / 3);

  return Base64UrlBytes.check(Schema.isMinLength(chars), Schema.isMaxLength(chars));
};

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
  ed25519: fixedBase64UrlBytes(32),
  mlDsa44: fixedBase64UrlBytes(1312),
});

export type InstallationPublicKeys = typeof InstallationPublicKeys.Type;

/** Registration envelope, also carried by a signed Telemetry Report. */
export const InstallationIdentityPublic = Schema.Struct({
  installationId: InstallationId,
  publicKeys: InstallationPublicKeys,
  pow: InstallationProofOfWork,
});

export type InstallationIdentityPublic = typeof InstallationIdentityPublic.Type;

/** Detached hybrid signatures over canonical Report bytes; both must verify. */
export const ReportSignatures = Schema.Struct({
  ed25519: fixedBase64UrlBytes(64),
  mlDsa44: fixedBase64UrlBytes(2420),
});

export type ReportSignatures = typeof ReportSignatures.Type;

/** Secret material kept only on the Host or Client; never serialized onto the wire. */
export interface InstallationSecretKeys {
  readonly ed25519: Uint8Array;
  readonly mlDsa44: Uint8Array;
}

/** Local key pair and proof-of-work backing one Installation ID. */
export interface InstallationKeyPair extends InstallationIdentityPublic {
  readonly secretKeys: InstallationSecretKeys;
}

/** Reserved: v1 identity generation has no configurable options. */
export type GenerateIdentityOptions = Record<string, never>;

export interface TelemetryIdentityGenerator {
  readonly generate: () => Promise<InstallationKeyPair>;
}

export interface TelemetrySigner {
  readonly sign: (payload: Uint8Array, keyPair: InstallationKeyPair) => Promise<ReportSignatures>;
}

export interface TelemetryVerifier {
  readonly verifyIdentity: (identity: InstallationIdentityPublic) => boolean;
  readonly verifySignatures: (
    payload: Uint8Array,
    identity: InstallationIdentityPublic,
    signatures: ReportSignatures
  ) => boolean;
}
