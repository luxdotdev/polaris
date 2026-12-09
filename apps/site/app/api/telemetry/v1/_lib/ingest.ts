import { createHash } from "node:crypto";
import type { Schema } from "effect";
import type { Ingest } from "./axiom";
import {
  accepted,
  notRegistered,
  rateLimited,
  rejected,
  secondsUntilTomorrow,
  unavailable,
} from "./http";
import type { Reservation, TelemetryStore } from "./store";

export const sha256 = (value: string | Uint8Array) =>
  createHash("sha256").update(value).digest("hex");

interface Write {
  store: TelemetryStore;
  ingest: Ingest;
  reservation: Reservation;
  row: Schema.Json;
  released: () => Promise<boolean>;
  validateReleasePayload?: () => Promise<Response | null>;
}

export async function writeOnce({
  store,
  ingest,
  reservation,
  row,
  released,
  validateReleasePayload,
}: Write) {
  const replay = await store.replay(reservation);

  if (replay === "committed") return accepted();

  if (replay === "pending") return unavailable();

  if (!(await released())) {
    return rejected(
      422,
      "unreleased_version",
      "The version and channel do not match a published Release.",
      "Send only from a published Release."
    );
  }

  const invalid = await validateReleasePayload?.();

  if (invalid != null) return invalid;
  const state = await store.reserve(reservation);

  if (state === "committed") return accepted();

  if (state === "pending") return unavailable();

  if (state === "not_registered") return notRegistered();

  if (state === "limited") return rateLimited();

  if (state === "daily_limit") return rateLimited(secondsUntilTomorrow(reservation.receivedAt));

  if (state === "conflict") {
    return rejected(
      409,
      "report_conflict",
      "A different Report already uses this Installation ID, hour and process.",
      "Retry the original Report unchanged."
    );
  }

  const outcome = await ingest(reservation.dataset, row);

  // On an ambiguous Axiom reply, keep the reservation rather than risk counting the Report twice.
  if (outcome !== "unknown") await store.finish(reservation, outcome === "confirmed");

  return outcome === "confirmed" ? accepted() : unavailable();
}

export const ttlForHour = (hour: string, maxAge: number, now: number) =>
  Math.ceil((Date.parse(hour) + maxAge - now) / 1_000) + 60;
