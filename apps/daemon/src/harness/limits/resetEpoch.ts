const MAX_DATE_MILLIS = 8_640_000_000_000_000;

/** Harness epochs outside the Date range are an unknown reset, not a reader failure. */
export const isoFromEpochMillis = (millis: number): string | null =>
  millis > 0 && millis <= MAX_DATE_MILLIS ? new Date(millis).toISOString() : null;

export const isoFromEpochSeconds = (seconds: number | null | undefined): string | null =>
  seconds == null ? null : isoFromEpochMillis(seconds * 1000);
