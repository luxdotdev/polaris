const MAX_DATE_SECONDS = 8_640_000_000_000;

/** Harness epochs outside the Date range are an unknown reset, not a reader failure. */
export const isoFromEpochSeconds = (seconds: number | null | undefined): string | null =>
  seconds != null && Number.isFinite(seconds) && seconds > 0 && seconds <= MAX_DATE_SECONDS
    ? new Date(seconds * 1000).toISOString()
    : null;
