/** Bounded per-instance cache for dashboard aggregates, never pages or session data. */
import type { TelemetryQueryFilter } from "@polaris/telemetry/query";

const WINDOW_MS = 5 * 60 * 1000;

const MAX_ENTRIES = 128;

export const dashboardWindowEnd = (now: number): string =>
  new Date(Math.floor(now / WINDOW_MS) * WINDOW_MS).toISOString();

export const cacheAggregate = <Result, Extra extends string = never>() => {
  const entries = new Map<string, { expiresAt: number; result: Promise<Result> }>();

  return (
    namespace: string,
    filter: TelemetryQueryFilter,
    extra: Extra | null,
    load: () => Promise<Result>
  ): Promise<Result> => {
    const now = Date.now();
    const normalized = Object.entries(filter).sort(([a], [b]) => a.localeCompare(b));
    const key = JSON.stringify([namespace, normalized, extra]);
    const cached = entries.get(key);

    if (cached !== undefined && cached.expiresAt > now) return cached.result;
    entries.delete(key);

    if (entries.size >= MAX_ENTRIES) {
      const oldest = entries.keys().next().value;

      if (oldest !== undefined) entries.delete(oldest);
    }

    const entry = { expiresAt: now + WINDOW_MS, result: load() };

    entries.set(key, entry);
    void entry.result.catch(() => {
      if (entries.get(key) === entry) entries.delete(key);
    });

    return entry.result;
  };
};
