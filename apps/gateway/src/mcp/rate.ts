/**
 * 60 calls a minute per Remote Agent (person and client), burst 20 (README: Rate). In memory:
 * the gateway runs as one replica.
 */
export const CALLS_PER_MINUTE = 60;

export const CALL_BURST = 20;

/** Buckets this many before the full ones are dropped; a full bucket is the same as none. */
const SWEEP_AT = 10_000;

export const rateLimiter = (now: () => number = Date.now) => {
  const buckets = new Map<string, { tokens: number; at: number }>();
  const perMs = CALLS_PER_MINUTE / 60_000;

  const sweep = () => {
    for (const [key, bucket] of buckets)
      if (bucket.tokens + (now() - bucket.at) * perMs >= CALL_BURST) buckets.delete(key);
  };

  /** Takes one call from the agent's bucket; false when it is empty. */
  return (personId: string, clientId: string): boolean => {
    const key = `${personId}\0${clientId}`;
    const t = now();
    const bucket = buckets.get(key) ?? { tokens: CALL_BURST, at: t };
    bucket.tokens = Math.min(CALL_BURST, bucket.tokens + (t - bucket.at) * perMs);
    bucket.at = t;

    if (buckets.size >= SWEEP_AT) sweep();
    buckets.set(key, bucket);

    if (bucket.tokens < 1) return false;
    bucket.tokens -= 1;

    return true;
  };
};
