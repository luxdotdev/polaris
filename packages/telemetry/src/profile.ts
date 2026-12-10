import { Schema } from "effect";
import { InstallationIdentityPublic, ReportSignatures } from "./identity/wire.ts";
import { ProfileId } from "./schema.ts";

export const PROFILE_MAX_BYTES = 16 * 1_024 * 1_024;

export const PROFILE_MAX_TTL_SECONDS = 120;

export const PROFILE_CONTENT_TYPE = "application/gzip";

export const ProfileUpload = Schema.Struct({
  identity: InstallationIdentityPublic,
  profileId: ProfileId,
  byteLength: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  sha256Hex: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
  expiresAtUnixSeconds: Schema.Int,
  signatures: ReportSignatures,
});

export type ProfileUpload = typeof ProfileUpload.Type;

export const profileSigningBytes = ({
  identity,
  profileId,
  byteLength,
  sha256Hex,
  expiresAtUnixSeconds,
}: Omit<ProfileUpload, "signatures">) =>
  new TextEncoder().encode(
    JSON.stringify([
      "polaris.telemetry.profile.v1",
      identity.installationId,
      profileId,
      byteLength,
      sha256Hex,
      expiresAtUnixSeconds,
    ])
  );
