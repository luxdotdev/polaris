import { ed25519 } from "@noble/curves/ed25519.js";
import { concatBytes } from "@noble/hashes/utils.js";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { Predicate, type Schema } from "effect";
import { TELEMETRY_SCHEMA_VERSION } from "../constants.ts";
import {
  decodeSignedTelemetryEnvelope,
  decodeOutgoingReport,
  type OutgoingReport,
  type SignedTelemetryEnvelope,
} from "../schema.ts";
import {
  decodeCanonicalBytes,
  decodePublicKeys,
  encodeBase64Url,
  installationIdOf,
  toInstallationIdentityPublic,
  verifyIdentity,
} from "./installation.ts";
import type {
  InstallationId,
  InstallationIdentityPublic,
  InstallationKeyPair,
  ReportSignatures,
} from "./wire.ts";

const encoder = new TextEncoder();

const REPORT_CONTEXT = encoder.encode(`polaris.telemetry.report.v${TELEMETRY_SCHEMA_VERSION}\0`);

// v1 canonical JSON: object keys in code-unit order; array order is part of the Report.
const canonicalReportBytes = (report: OutgoingReport): Uint8Array =>
  encoder.encode(
    JSON.stringify(report, (_key, value: Schema.Json) => {
      if (!Predicate.isObject(value) || Array.isArray(value)) return value;

      return Object.fromEntries(
        Object.entries(value).sort(([left], [right]) => Number(left > right) - Number(left < right))
      );
    })
  );

const signingMessage = (payload: Uint8Array, installationId: InstallationId): Uint8Array =>
  concatBytes(REPORT_CONTEXT, encoder.encode(installationId), payload);

/** Sign canonical Report bytes with both keys in the Report signature domain. */
export const sign = async (
  payload: Uint8Array,
  keyPair: InstallationKeyPair
): Promise<ReportSignatures> => {
  const message = signingMessage(payload, keyPair.installationId);

  return {
    ed25519: encodeBase64Url(ed25519.sign(message, keyPair.secretKeys.ed25519)),
    mlDsa44: encodeBase64Url(ml_dsa44.sign(message, keyPair.secretKeys.mlDsa44)),
  };
};

/** Verify both detached signatures. This does not validate registration proof-of-work. */
export const verifySignatures = (
  payload: Uint8Array,
  identity: InstallationIdentityPublic,
  signatures: ReportSignatures
): boolean => {
  try {
    if (installationIdOf(identity.publicKeys) !== identity.installationId) return false;

    const keys = decodePublicKeys(identity.publicKeys);
    const message = signingMessage(payload, identity.installationId);
    const edSignature = decodeCanonicalBytes(signatures.ed25519, ed25519.lengths.signature);
    const pqSignature = decodeCanonicalBytes(signatures.mlDsa44, ml_dsa44.lengths.signature);

    return (
      ed25519.verify(edSignature, message, keys.ed25519, { zip215: false }) &&
      ml_dsa44.verify(pqSignature, message, keys.mlDsa44)
    );
  } catch {
    return false;
  }
};

export const signEnvelope = async <Report extends OutgoingReport>(
  report: Report,
  keyPair: InstallationKeyPair
): Promise<Omit<SignedTelemetryEnvelope, "report"> & { readonly report: Report }> => {
  decodeOutgoingReport(report);

  if (report.installationId !== keyPair.installationId) {
    throw new Error("Telemetry Report Installation ID does not match signing keys");
  }

  return {
    identity: toInstallationIdentityPublic(keyPair),
    signatures: await sign(canonicalReportBytes(report), keyPair),
    report,
  };
};

/** Check the wire schema, identity, proof-of-work and both signatures before ingest. */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- This ingest boundary decodes untrusted input before use.
export const verifyEnvelope = (input: unknown): boolean => {
  try {
    const { identity, signatures, report } = decodeSignedTelemetryEnvelope(input);

    return (
      report.installationId === identity.installationId &&
      verifyIdentity(identity) &&
      verifySignatures(canonicalReportBytes(report), identity, signatures)
    );
  } catch {
    return false;
  }
};
