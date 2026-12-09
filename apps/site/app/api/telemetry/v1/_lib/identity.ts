import {
  InstallationIdentityPublic,
  REGISTRATION_POW_HEADER,
  REGISTRATION_POW_STATUS,
  RegistrationDifficulty,
  verifyIdentity,
  verifySignatures,
  type InstallationPublicKeys,
  type ReportSignatures,
} from "@polaris/telemetry/identity";
import { Schema } from "effect";
import { apiError } from "../../../../../lib/api-error";
import {
  accepted,
  badSignature,
  decodeBody,
  guarded,
  notRegistered,
  rateLimited,
  secondsUntilTomorrow,
  unavailable,
  rejected,
  type Admission,
} from "./http";
import type { TelemetryStore } from "./store";

const isDifficulty = Schema.is(RegistrationDifficulty);

const proofRequired = (bits: number) =>
  apiError({
    status: REGISTRATION_POW_STATUS,
    code: "proof_required",
    error: "This network needs a stronger registration proof.",
    fix: `Retry with the proof-of-work difficulty in ${REGISTRATION_POW_HEADER}.`,
    headers: { [REGISTRATION_POW_HEADER]: String(bits) },
  });

export const sameKeys = (a: InstallationPublicKeys, b: InstallationPublicKeys) =>
  a.ed25519 === b.ed25519 && a.mlDsa44 === b.mlDsa44;

export async function registrationFor(store: TelemetryStore, identity: InstallationIdentityPublic) {
  const pinned = await store.getRegistration(identity.installationId);

  if (!pinned) return notRegistered();

  return sameKeys(pinned.publicKeys, identity.publicKeys) ? pinned : badSignature();
}

export async function authenticateDetached(
  store: TelemetryStore,
  identity: InstallationIdentityPublic,
  bytes: Uint8Array,
  signatures: ReportSignatures
) {
  if (!verifyIdentity(identity) || !verifySignatures(bytes, identity, signatures))
    return badSignature();

  return registrationFor(store, identity);
}

export const registerRoute = (admit: Admission, store: TelemetryStore, now = Date.now) =>
  guarded(admit, "register", async (request) => {
    const identity = await decodeBody(request, 4_096, InstallationIdentityPublic);

    if (identity instanceof Response) return identity;

    if (!verifyIdentity(identity, { registration: true })) {
      return rejected(
        400,
        "invalid_identity",
        "The Installation ID or its proof-of-work is invalid.",
        "Register with the original public keys and a valid proof-of-work."
      );
    }

    const { installationId, publicKeys, pow } = identity;

    const result = await store.register(
      installationId,
      publicKeys,
      request.headers,
      pow.difficultyBits
    );

    if (result === "new") return accepted();

    if (result === "limited") return rateLimited(secondsUntilTomorrow(now()));

    if (isDifficulty(result)) return proofRequired(result);

    const pinned = await store.getRegistration(installationId);

    if (!pinned) return unavailable();

    return sameKeys(pinned.publicKeys, publicKeys)
      ? accepted()
      : rejected(
          409,
          "identity_conflict",
          "Different keys are already registered for this Installation ID.",
          "Use the registered keys or generate a new Installation ID."
        );
  });
