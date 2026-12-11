import { Schema } from "effect";

const MAX_RESPONSE_TOKENS = 10_000_000_000;

export const ResponseTokenCount = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: MAX_RESPONSE_TOKENS })
);

const isCount = (count: number) =>
  Number.isSafeInteger(count) && count >= 0 && count <= MAX_RESPONSE_TOKENS;

/** Validate normalized responses, not cumulative counters used to derive them. */
export const hasValidCounts = (row: {
  readonly input: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly cacheWrite1h: number;
  readonly output: number;
  readonly reasoning?: number;
}) =>
  isCount(row.input) &&
  isCount(row.cacheRead) &&
  isCount(row.cacheWrite) &&
  isCount(row.cacheWrite1h) &&
  isCount(row.output) &&
  isCount(row.reasoning ?? 0) &&
  isCount(row.input + row.cacheRead + row.cacheWrite);
