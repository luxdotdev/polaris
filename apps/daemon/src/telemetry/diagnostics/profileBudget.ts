/**
 * Performance budget detection and persisted 1-per-UTC-day cap for CPU Profiles
 * (ADR 0142, ENG-1386).
 */
import { rmSync } from "node:fs";
import { ProfileId, UtcHour, toUtcHour } from "@polaris/telemetry/schema";
import { Schema } from "effect";
import { readPrivateFile, replacePrivateFile } from "@polaris/telemetry/send/files";

export {
  DEFAULT_PROFILE_BUDGETS,
  isBudgetExceeded,
  type BudgetMetric,
  type BudgetSample,
  type ProfileBudgets,
} from "./profileMetrics.ts";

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
  readonly peekPending: () => ProfileId | null;
  readonly clearPending: (id?: ProfileId) => void;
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
    peekPending: () => load().pending?.id ?? null,
    clearPending: (id) => {
      const current = load();

      if (current.pending === null || (id !== undefined && current.pending.id !== id)) return;
      persist({ ...current, pending: null });
    },
    reset: () => {
      saved = undefined;
      rmSync(path, { force: true });
      saved = EMPTY_STATE;
    },
  };
};
