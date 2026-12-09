import { Duration } from "effect";

// The longest supported Plan Limit is monthly (ADR 0130).
const MAX_RESET_DELAY = Duration.toMillis(Duration.days(31));

/** Validate against the end of the Turn, not the current time after a restart or Resume. */
export const resetTime = (value: string | null | undefined, observedAt: number): number | null => {
  if (value == null) return null;
  const at = Date.parse(value);

  return at > observedAt && at - observedAt <= MAX_RESET_DELAY ? at : null;
};
