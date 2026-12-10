import {
  PROFILE_MAX_BYTES,
  PROFILE_MAX_TTL_SECONDS,
  ProfileUpload,
  profileSigningBytes,
  type InstallationId,
  type ProfileId,
} from "@polaris/telemetry";
import { apiError } from "../../../../../lib/api-error";
import {
  decodeBody,
  guarded,
  notRegistered,
  rateLimited,
  rejected,
  secondsUntilTomorrow,
  type Admission,
} from "./http";
import { authenticateDetached } from "./identity";
import { sha256 } from "./ingest";
import { profileMinRegistrationAgeMs, type TelemetryStore } from "./store";

export interface ProfilePut {
  id: ProfileId;
  installationId: InstallationId;
  byteLength: number;
  sha256Hex: string;
  expiresAtUnixSeconds: number;
}

export type Presign = (
  put: ProfilePut,
  signedAt: number
) => Promise<{ url: string; headers: Record<string, string> }>;

interface Profiles {
  admit: Admission;
  store: TelemetryStore;
  presign: Presign;
  now?: () => number;
}

const invalidExpiry = () =>
  rejected(
    422,
    "invalid_profile_expiry",
    "The CPU Profile upload expiry is outside the allowed window.",
    "Sign an expiry during the next 120 seconds."
  );

const dayEnding = () =>
  apiError({
    status: 429,
    code: "profile_day_ending",
    error: "The UTC day is ending; there is no time left to upload a CPU Profile.",
    fix: "Retry after the number of seconds in Retry-After.",
    headers: { "Retry-After": "1" },
  });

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

    const ttl = expiresAtUnixSeconds - Math.floor(now() / 1_000);

    if (ttl < 1 || ttl > PROFILE_MAX_TTL_SECONDS) return invalidExpiry();

    const pin = await authenticateDetached(
      store,
      identity,
      profileSigningBytes(profile),
      signatures
    );

    if (pin instanceof Response) return pin;
    const time = now();
    const seconds = Math.floor(time / 1_000);
    const endOfDay = (Math.floor(seconds / 86_400) + 1) * 86_400 - 1;
    const expiry = Math.min(expiresAtUnixSeconds, endOfDay);

    if (expiresAtUnixSeconds <= seconds) return invalidExpiry();

    if (expiry <= seconds) return dayEnding();

    if (time - pin.registeredAt < profileMinRegistrationAgeMs) {
      return rejected(
        403,
        "profile_registration_too_recent",
        "CPU Profiles require an Installation ID registered for at least seven days.",
        "Wait until seven days have passed since registration."
      );
    }

    const { installationId } = identity;
    const digest = sha256(JSON.stringify([profileId, byteLength, sha256Hex]));

    const claim = await store.claimProfileDay({
      installationId,
      digest,
      receivedAt: time,
      registeredAt: pin.registeredAt,
      expiresAt: expiry * 1_000,
    });

    if (claim === "not_registered") return notRegistered();

    if (claim === "limited") return rateLimited(secondsUntilTomorrow(time));

    if (claim === "conflict") {
      return rejected(
        409,
        "profile_daily_limit",
        "This Installation ID has already requested a different CPU Profile today.",
        "Wait until the next UTC day before uploading another CPU Profile."
      );
    }

    const signedAt = now();

    if (Math.floor(signedAt / 1_000) >= expiry) {
      return expiry === endOfDay ? dayEnding() : invalidExpiry();
    }

    const put = await presign(
      { id: profileId, installationId, byteLength, sha256Hex, expiresAtUnixSeconds: expiry },
      signedAt
    );

    return Response.json(put, { headers: { "Cache-Control": "no-store" } });
  });
