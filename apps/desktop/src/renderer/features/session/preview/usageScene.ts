import { PlanLimit } from "@polaris/protocol";

/** Plan Limits for the preview: the session view's and Settings → Usage's. */

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const later = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();

export const LIMITS = [
  PlanLimit.make({
    provider: "claude",
    account: null,
    source: "harness",
    harness: "claude",
    kind: "five-hour",
    scope: null,
    windowMinutes: 300,
    usedPercent: 42,
    status: "ok",
    resetsAt: later(130),
    observedAt: ago(1),
    plan: "max",
  }),
  PlanLimit.make({
    provider: "claude",
    account: null,
    source: "harness",
    harness: "claude",
    kind: "weekly",
    scope: null,
    windowMinutes: 10_080,
    usedPercent: 18,
    status: "ok",
    resetsAt: later(4 * 24 * 60),
    observedAt: ago(1),
    plan: "max",
  }),
];

const window_ = (
  harness: string,
  kind: string,
  scope: string | null,
  usedPercent: number,
  status: "ok" | "warning" = "ok"
) =>
  PlanLimit.make({
    provider: harness,
    account: null,
    source: "harness",
    harness,
    kind,
    scope,
    windowMinutes: kind === "weekly" ? 10_080 : 300,
    usedPercent,
    status,
    resetsAt: later(kind === "weekly" ? 4 * 24 * 60 : 228),
    observedAt: ago(1),
    plan: harness === "claude" ? "max" : "pro",
    // The Daemon's typical 5-hour window, on Claude's whole-plan weekly.
    weeklyPerSession: harness === "claude" && kind === "weekly" && scope === null ? 14.6 : null,
  });

/**
 * Settings → Usage: Claude with two windows (Paper S2) or three (its model-scoped weekly), and
 * Codex. Forecasts: 5-hour in reserve, weekly in deficit (runs out), a near-limit run-out.
 */
export const usageLimits = (scene: string) => [
  window_("claude", "five-hour", null, 16),
  window_("claude", "weekly", null, 62),
  ...(scene === "usage-3" ? [window_("claude", "weekly", "Fable", 92, "warning")] : []),
  window_("codex", "five-hour", null, 99.6, "warning"),
  window_("codex", "weekly", null, 0.4),
];

export const isUsage = (scene: string) => scene === "usage-2" || scene === "usage-3";

/**
 * The composer's usage-running-low scenes: alone, behind the context bar near 100%, and a
 * status-only warning (no percentage).
 */
export const LOW_USAGE_SCENES = ["low-usage", "low-usage-context", "low-usage-status"] as const;

const statusOnly = (scope: string) =>
  PlanLimit.make({
    provider: "claude",
    account: null,
    source: "harness",
    harness: "claude",
    kind: "weekly",
    scope,
    windowMinutes: 10_080,
    usedPercent: null,
    status: "warning",
    resetsAt: later(2 * 24 * 60),
    observedAt: ago(1),
    plan: "max",
  });

export const lowUsageLimits = (scene: string) => [
  window_("claude", "five-hour", null, 46),
  window_("claude", "weekly", null, 71),
  scene === "low-usage-status" ? statusOnly("Opus") : window_("claude", "weekly", "Opus", 92),
];
