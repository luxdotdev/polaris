/**
 * The Desktop App's own hourly rollup (ADR 0142, ENG-1384): what the renderer reports in batches
 * and what main samples, folded per UTC hour into a client Report draft.
 */
import type { TelemetryChannel } from "@polaris/telemetry/consent";
import {
  emptyHistogram,
  type FixedHistogram,
  HISTOGRAM_SPECS,
  recordHistogramSample,
} from "@polaris/telemetry/histograms";
import {
  type AppVersion,
  type ErrorCounter,
  type ErrorTag,
  type FeatureKey,
  type HostCountBucket,
  type HourlyTelemetryReport,
  type OnboardingMilestone,
  type TelemetryEnvironment,
  toUtcHour,
  type UtcHour,
} from "@polaris/telemetry/schema";
import type { ClientTelemetryBatch } from "../../shared/telemetryContract.ts";

export type ClientReportDraft = Omit<HourlyTelemetryReport, "installationId">;

type Histogram = "workspaceSwitchMs" | "frameBudgetMs" | "memoryMb" | "startupMs";

interface Hour {
  readonly histograms: Partial<Record<Histogram, FixedHistogram>>;
  droppedFrames: number;
  longTasks: number;
  hostCount: number;
  readonly features: Map<FeatureKey, number>;
  readonly onboarding: Set<OnboardingMilestone>;
  readonly errors: Map<ErrorTag, number>;
}

const newHour = (): Hour => ({
  histograms: {},
  droppedFrames: 0,
  longTasks: 0,
  hostCount: 0,
  features: new Map(),
  onboarding: new Set(),
  errors: new Map(),
});

/** Frames a long frame took past its own: 50 ms at 120 Hz (8.3 ms) drops 6. */
export const droppedFramesOf = (durationMs: number, refreshHz: number) => {
  const interval = 1000 / Math.max(1, refreshHz);

  return Math.max(0, Math.ceil(durationMs / interval) - 1);
};

export const hostCountBucket = (count: number): HostCountBucket | undefined => {
  if (count <= 0) return undefined;

  if (count === 1) return "1";

  if (count <= 3) return "2-3";

  return count <= 7 ? "4-7" : "8+";
};

export interface ReportFacts {
  readonly channel: TelemetryChannel;
  readonly appVersion: AppVersion;
  readonly environment: Omit<TelemetryEnvironment, "hostCountBucket">;
}

/** Hours with activity, kept in memory until a tick drains the completed ones. */
export const clientRollup = () => {
  const hours = new Map<UtcHour, Hour>();

  const at = (now: number) => {
    const key = toUtcHour(now);
    const found = hours.get(key);

    if (found !== undefined) return found;
    const fresh = newHour();
    hours.set(key, fresh);

    return fresh;
  };

  const sample = (hour: Hour, name: Histogram, value: number) => {
    const bounds = HISTOGRAM_SPECS[name].bounds;
    hour.histograms[name] = recordHistogramSample(
      hour.histograms[name] ?? emptyHistogram(bounds),
      bounds,
      value
    );
  };

  const draftOf = (hour: UtcHour, h: Hour, facts: ReportFacts): ClientReportDraft => {
    const bucket = hostCountBucket(h.hostCount);

    return {
      kind: "hourly",
      processKind: "client",
      schemaVersion: 1,
      origin: "live",
      channel: facts.channel,
      appVersion: facts.appVersion,
      hour,
      environment:
        bucket === undefined
          ? facts.environment
          : { ...facts.environment, hostCountBucket: bucket },
      histograms: h.histograms,
      usage: [],
      features: [...h.features].map(([feature, count]) => ({ feature, count })),
      onboarding: [...h.onboarding],
      errors: [...h.errors].map(([tag, count]) => ({ tag, count })),
      droppedFrames: h.droppedFrames,
      longTasks: h.longTasks,
    };
  };

  return {
    record: (now: number, batch: ClientTelemetryBatch, refreshHz: number) => {
      const hour = at(now);

      for (const ms of batch.workspaceSwitchMs) sample(hour, "workspaceSwitchMs", ms);

      for (const ms of batch.longFrames) {
        sample(hour, "frameBudgetMs", ms);
        hour.droppedFrames += droppedFramesOf(ms, refreshHz);
      }

      hour.longTasks += batch.longTasks;
      hour.hostCount = Math.max(hour.hostCount, batch.hostCount);

      for (const { feature, count } of batch.features)
        hour.features.set(feature, (hour.features.get(feature) ?? 0) + count);
    },
    /** Error kinds (never messages); the sender drops them unless crash reports are on. */
    recordErrors: (now: number, errors: ReadonlyArray<ErrorCounter>) => {
      const hour = at(now);

      for (const { tag, count } of errors)
        hour.errors.set(tag, (hour.errors.get(tag) ?? 0) + count);
    },
    memory: (now: number, mb: number) => sample(at(now), "memoryMb", mb),
    startup: (now: number, ms: number) => sample(at(now), "startupMs", ms),
    milestone: (hourOf: UtcHour, milestone: OnboardingMilestone) => {
      const hour = hours.get(hourOf) ?? newHour();
      hours.set(hourOf, hour);
      hour.onboarding.add(milestone);
    },
    /** Every completed hour's draft, oldest first; the current hour keeps rolling up. */
    drain: (now: number, facts: ReportFacts): ReadonlyArray<ClientReportDraft> => {
      const current = toUtcHour(now);
      const done = [...hours.keys()].filter((hour) => hour < current).toSorted();

      return done.map((hour) => {
        const h = hours.get(hour) ?? newHour();
        hours.delete(hour);

        return draftOf(hour, h, facts);
      });
    },
    clear: () => hours.clear(),
  };
};

export type ClientRollup = ReturnType<typeof clientRollup>;
