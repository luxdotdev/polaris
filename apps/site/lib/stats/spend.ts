/**
 * Estimated spend: a row's tokens at the Model's API list prices, with the same price resolution
 * local Usage uses. Never what anyone paid; cost is never collected (ADR 0142).
 */
import { type PriceTable, resolvePrice } from "@polaris/client/usage";
import type { HostDayUsage } from "./records";

type PriceableUsage = Pick<
  HostDayUsage,
  "model" | "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens"
>;

/** Prices each usage row once per Model id; null where no list prices the Model. */
export const spendEstimator = (table: PriceTable) => {
  const rates = new Map<string, ReturnType<typeof resolvePrice>>();

  return (row: PriceableUsage): number | null => {
    if (!rates.has(row.model)) rates.set(row.model, resolvePrice(table, row.model));
    const price = rates.get(row.model)?.rates;

    if (price === undefined) return null;

    return (
      row.inputTokens * price.input +
      row.outputTokens * price.output +
      row.cacheReadTokens * price.cacheRead +
      row.cacheWriteTokens * price.cacheWrite
    );
  };
};
