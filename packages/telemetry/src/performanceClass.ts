/**
 * Host Performance Class (CONTEXT.md, ADR 0142, ENG-1382).
 * Low: <= 4 cores or <= 4 GB RAM. High: >= 12 cores and >= 32 GB RAM. Otherwise mid.
 */
import { Schema } from "effect";

export const PERFORMANCE_CLASSES = ["low", "mid", "high"] as const;

export const PerformanceClass = Schema.Literals(PERFORMANCE_CLASSES);

export type PerformanceClass = typeof PerformanceClass.Type;

export interface HardwareSpec {
  readonly cores: number;
  readonly memGB: number;
}

export const performanceClass = (spec: HardwareSpec): PerformanceClass => {
  if (!Number.isFinite(spec.cores) || !Number.isFinite(spec.memGB)) return "low";

  if (spec.cores <= 4 || spec.memGB <= 4) return "low";

  if (spec.cores >= 12 && spec.memGB >= 32) return "high";

  return "mid";
};
