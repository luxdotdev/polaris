import {
  InstallationIdentityPublic,
  installationIdOf,
  verifyIdentity,
  verifySignatures,
  type InstallationPublicKeys,
  type ReportSignatures,
} from "@polaris/telemetry/identity";
import {
  accepted,
  badSignature,
  decodeBody,
  guarded,
  notRegistered,
  rejected,
  type Admission,
} from "./http";
import type { TelemetryStore } from "./store";

export const sameKeys = (a: InstallationPublicKeys, b: InstallationPublicKeys) =>
  a.ed25519 === b.ed25519 && a.mlDsa44 === b.mlDsa44;

function matchesId(identity: InstallationIdentityPublic) {
  try {
    return installationIdOf(identity.publicKeys) === identity.installationId;
  } catch {
    return false;
  }
}

export async function authenticateDetached(
  store: TelemetryStore,
  identity: InstallationIdentityPublic,
  bytes: Uint8Array,
  signatures: ReportSignatures
) {
  const pinned = await store.getRegistration(identity.installationId);

  if (!pinned) return notRegistered();

  if (!sameKeys(pinned.publicKeys, identity.publicKeys)) return badSignature();
  const registered = { ...identity, publicKeys: pinned.publicKeys };

  return verifyIdentity(registered) && verifySignatures(bytes, registered, signatures)
    ? null
    : badSignature();
}

export const registerRoute = (admit: Admission, store: TelemetryStore) =>
  guarded(admit, "register", async (request) => {
    const identity = await decodeBody(request, 4_096, InstallationIdentityPublic);

    if (identity instanceof Response) return identity;

    if (!matchesId(identity) || !verifyIdentity(identity)) {
      return rejected(
        400,
        "invalid_identity",
        "The Installation ID or its proof-of-work is invalid.",
        "Register with the original public keys and a valid proof-of-work."
      );
    }

    const { installationId, publicKeys } = identity;

    if (await store.register(installationId, publicKeys)) return accepted();
    const pinned = await store.getRegistration(installationId);

    return pinned && sameKeys(pinned.publicKeys, publicKeys)
      ? accepted()
      : rejected(
          409,
          "identity_conflict",
          "Different keys are already registered for this Installation ID.",
          "Use the registered keys or generate a new Installation ID."
        );
  });
