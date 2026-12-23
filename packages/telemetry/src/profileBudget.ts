/** The performance budgets that let the Daemon and the Desktop App capture a CPU Profile (ADR 0142). */
export type BudgetMetric = "turn-latency" | "workspace-switch" | "frame-budget";

export interface ProfileBudgets {
  /** Turn latency threshold in ms above which a Daemon/Client profile may capture. */
  readonly turnLatencyMs: number;
  /** Workspace switch budget in ms (CONTEXT.md / AGENTS.md: < 100 ms). */
  readonly workspaceSwitchMs: number;
  /** Render frame duration budget in ms (60 Hz = 16.7 ms; 120 Hz = 8.3 ms). */
  readonly frameBudgetMs: number;
}

export const DEFAULT_PROFILE_BUDGETS: ProfileBudgets = {
  turnLatencyMs: 5_000,
  workspaceSwitchMs: 100,
  frameBudgetMs: 16.7,
};

export interface BudgetSample {
  readonly metric: BudgetMetric;
  readonly observedMs: number;
}

/** Returns true strictly when `observedMs` is finite and exceeds the metric's budget. */
export const isBudgetExceeded = (
  sample: BudgetSample,
  budgets: ProfileBudgets = DEFAULT_PROFILE_BUDGETS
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
