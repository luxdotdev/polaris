export type DesktopBudgetMetric = "turn-latency" | "workspace-switch" | "frame-budget";

export interface DesktopProfileBudgets {
  readonly turnLatencyMs: number;
  readonly workspaceSwitchMs: number;
  readonly frameBudgetMs: number;
}

export const DEFAULT_DESKTOP_PROFILE_BUDGETS: DesktopProfileBudgets = {
  turnLatencyMs: 5_000,
  workspaceSwitchMs: 100,
  frameBudgetMs: 16.7,
};

export interface DesktopBudgetSample {
  readonly metric: DesktopBudgetMetric;
  readonly observedMs: number;
}

export const isDesktopBudgetExceeded = (
  sample: DesktopBudgetSample,
  budgets: DesktopProfileBudgets = DEFAULT_DESKTOP_PROFILE_BUDGETS
): boolean => {
  if (!Number.isFinite(sample.observedMs) || sample.observedMs <= 0) return false;

  switch (sample.metric) {
    case "turn-latency":
      return sample.observedMs > budgets.turnLatencyMs;
    case "workspace-switch":
      return sample.observedMs > budgets.workspaceSwitchMs;
    case "frame-budget":
      return sample.observedMs > budgets.frameBudgetMs;
  }
};
