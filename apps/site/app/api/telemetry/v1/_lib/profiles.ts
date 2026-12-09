import {
  PROFILE_MAX_BYTES,
  PROFILE_MAX_TTL_SECONDS,
  ProfileUpload,
  profileSigningBytes,
  type InstallationId,
  type ProfileId,
} from "@polaris/telemetry";
import { decodeBody, guarded, rejected, type Admission } from "./http";
import { authenticateDetached } from "./identity";
import { sha256 } from "./ingest";
import type { TelemetryStore } from "./store";

export interface ProfilePut {
  id: ProfileId;
  installationId: InstallationId;
  byteLength: number;
  sha256Hex: string;
  expiresAtUnixSeconds: number;
}

export type Presign = (
  put: ProfilePut
) => Promise<{ url: string; headers: Record<string, string> }>;

interface Profiles {
  admit: Admission;
  store: TelemetryStore;
  presign: Presign;
  now?: () => number;
}

export const profilesRoute = ({ admit, store, presign, now = Date.now }: Profiles) =>
  guarded(admit, "profiles", async (request) => {
    const profile = await decodeBody(request, 8_192, ProfileUpload);

    if (profile instanceof Response) return profile;

    const { identity, signatures, profileId, byteLength, sha256Hex, expiresAtUnixSeconds } =
      profile;

    if (byteLength > PROFILE_MAX_BYTES) {
      return rejected(
        413,
        "profile_too_large",
        "The CPU Profile exceeds the size limit.",
        "Send a gzip CPU Profile no larger than 16 MiB."
      );
    }

    const time = now();
    const ttl = expiresAtUnixSeconds - Math.floor(time / 1_000);

    if (ttl < 1 || ttl > PROFILE_MAX_TTL_SECONDS) {
      return rejected(
        422,
        "invalid_profile_expiry",
        "The CPU Profile upload expiry is outside the allowed window.",
        "Sign an expiry during the next 120 seconds."
      );
    }

    const authentication = await authenticateDetached(
      store,
      identity,
      profileSigningBytes(profile),
      signatures
    );

    if (authentication) return authentication;
    const { installationId } = identity;
    const day = new Date(time).toISOString().slice(0, 10);
    const digest = sha256(JSON.stringify([profileId, byteLength, sha256Hex]));

    if (!(await store.claimProfileDay(installationId, day, digest))) {
      return rejected(
        409,
        "profile_daily_limit",
        "This Installation ID has already requested a different CPU Profile today.",
        "Wait until the next UTC day before uploading another CPU Profile."
      );
    }

    const endOfDay = (Math.floor(time / 86_400_000) + 1) * 86_400 - 1;

    const put = await presign({
      id: profileId,
      installationId,
      byteLength,
      sha256Hex,
      expiresAtUnixSeconds: Math.min(expiresAtUnixSeconds, endOfDay),
    });

    return Response.json(put, { headers: { "Cache-Control": "no-store" } });
  });
