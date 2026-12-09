/**
 * Performance budget detection and persisted 1-per-UTC-day cap for CPU Profiles
 * (ADR 0142, ENG-1386).
 */
import { rmSync } from "node:fs";
import { ProfileId, UtcHour, toUtcHour } from "@polaris/telemetry";
import { Schema } from "effect";
import { readPrivateFile, replacePrivateFile } from "@polaris/telemetry/send";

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

const UtcDay = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/));

const PendingProfile = Schema.Struct({
  id: ProfileId,
  hour: UtcHour,
});

const ProfileDayState = Schema.Struct({
  lastDay: Schema.NullOr(UtcDay),
  pending: Schema.NullOr(PendingProfile),
});

type ProfileDayState = typeof ProfileDayState.Type;

const decodeState = Schema.decodeUnknownSync(Schema.fromJsonString(ProfileDayState), {
  onExcessProperty: "error",
});

const EMPTY_STATE: ProfileDayState = { lastDay: null, pending: null };

export const utcDayOf = (nowMs: number): string => new Date(nowMs).toISOString().slice(0, 10);

export interface ProfileDayStore {
  readonly canCaptureToday: (nowMs: number) => boolean;
  readonly markCaptured: (nowMs: number) => void;
  readonly recordUploaded: (id: ProfileId, nowMs: number) => void;
  readonly takePending: (hour?: UtcHour) => ProfileId | null;
  readonly clearPending: () => void;
  readonly reset: () => void;
}

/** Private on-disk tracker enforcing at most one CPU Profile per UTC day across restarts. */
export const profileDayStore = (path: string): ProfileDayStore => {
  let saved: ProfileDayState | undefined;

  const load = (): ProfileDayState => {
    if (saved !== undefined) return saved;
    const raw = readPrivateFile(path, 4_096);

    if (raw === undefined) {
      saved = EMPTY_STATE;

      return saved;
    }

    try {
      saved = decodeState(raw);
    } catch {
      saved = EMPTY_STATE;
    }

    return saved;
  };

  const persist = (state: ProfileDayState): void => {
    replacePrivateFile(path, JSON.stringify(state));
    saved = state;
  };

  return {
    canCaptureToday: (nowMs) => load().lastDay !== utcDayOf(nowMs),
    markCaptured: (nowMs) => {
      const current = load();

      persist({ ...current, lastDay: utcDayOf(nowMs) });
    },
    recordUploaded: (id, nowMs) => {
      persist({ lastDay: utcDayOf(nowMs), pending: { id, hour: toUtcHour(nowMs) } });
    },
    takePending: (hour) => {
      const current = load();

      if (current.pending === null) return null;

      if (hour !== undefined && current.pending.hour !== hour) return null;
      const id = current.pending.id;

      persist({ ...current, pending: null });

      return id;
    },
    clearPending: () => {
      const current = load();

      if (current.pending === null) return;
      persist({ ...current, pending: null });
    },
    reset: () => {
      saved = undefined;
      rmSync(path, { force: true });
      saved = EMPTY_STATE;
    },
  };
};
