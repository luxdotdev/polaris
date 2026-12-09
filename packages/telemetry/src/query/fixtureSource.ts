/**
 * In-memory fixture-backed `TelemetryQuerySource` (ENG-1382).
 * Computes the exact dashboard views over a slice of `TelemetryReport`s so the
 * site's internal dashboards and public `/stats` work offline and in tests.
 */
import {
  emptyHistogram,
  HISTOGRAM_SPECS,
  histogramQuantile,
  mergeHistograms,
  type FixedHistogram,
} from "../histograms.ts";
import {
  isHourlyReport,
  ONBOARDING_MILESTONES,
  type AgentUsageEntry,
  type ErrorTag,
  type FeatureKey,
  type HourlyTelemetryReport,
  type OnboardingMilestone,
  type TelemetryReport,
} from "../schema.ts";
import type {
  DailyModelShareRow,
  EnvironmentMixDimension,
  EnvironmentMixRow,
  FeatureAdoptionRow,
  HeadlineSummary,
  ModelReachPreferenceRow,
  ModelSpeedRow,
  OnboardingFunnelRow,
  PerformanceBudgetRow,
  ReliabilityRow,
  TelemetryQueryFilter,
  TelemetryQuerySource,
} from "./types.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

const OTHER_BUCKET = "Other";

interface TimeBounds {
  readonly startMs: number;
  readonly endMs: number;
  readonly prevStartMs: number;
}

const latestHourMs = (reports: ReadonlyArray<TelemetryReport>): number => {
  let max = 0;

  for (const report of reports) {
    const ms = Date.parse(report.hour);

    if (ms > max) max = ms;
  }

  return max === 0 ? Date.now() : max + 60 * 60 * 1000;
};

export const resolveBounds = (
  reports: ReadonlyArray<TelemetryReport>,
  filter: TelemetryQueryFilter
): TimeBounds => {
  const endMs = filter.endTime === undefined ? latestHourMs(reports) : Date.parse(filter.endTime);
  const rangeMs = (filter.rangeDays ?? 30) * DAY_MS;
  const startMs = filter.startTime === undefined ? endMs - rangeMs : Date.parse(filter.startTime);
  const spanMs = Math.max(DAY_MS, endMs - startMs);

  return { startMs, endMs, prevStartMs: startMs - spanMs };
};

const matchesMetadata = (report: TelemetryReport, filter: TelemetryQueryFilter): boolean => {
  if (filter.channel !== undefined && report.channel !== filter.channel) return false;

  if (filter.appVersion !== undefined && report.appVersion !== filter.appVersion) return false;

  if (filter.origin !== undefined && report.origin !== filter.origin) return false;

  if (filter.processKind !== undefined && report.processKind !== filter.processKind) return false;

  if (
    filter.performanceClass !== undefined &&
    report.environment.performanceClass !== filter.performanceClass
  ) {
    return false;
  }

  return true;
};

export const inWindow = (
  reports: ReadonlyArray<TelemetryReport>,
  filter: TelemetryQueryFilter,
  startMs: number,
  endMs: number
): ReadonlyArray<TelemetryReport> =>
  reports.filter((report) => {
    if (!matchesMetadata(report, filter)) return false;
    const ms = Date.parse(report.hour);

    return ms >= startMs && ms < endMs;
  });

const matchingUsage = (
  report: HourlyTelemetryReport,
  filter: TelemetryQueryFilter
): ReadonlyArray<AgentUsageEntry> =>
  filter.sessionStart === undefined
    ? report.usage
    : report.usage.filter((entry) => entry.sessionStart === filter.sessionStart);

const summarizePeriod = (reports: ReadonlyArray<TelemetryReport>, filter: TelemetryQueryFilter) => {
  let outputTokens = 0;
  let turns = 0;
  const hosts = new Set<string>();
  let tpsHist = emptyHistogram(HISTOGRAM_SPECS.tokensPerSec.bounds);

  for (const report of reports) {
    if (!isHourlyReport(report)) continue;
    const entries = matchingUsage(report, filter);

    if (entries.length === 0) continue;
    hosts.add(report.installationId);

    for (const entry of entries) {
      outputTokens += entry.outputTokens;
      turns += entry.turns;

      if (entry.tokensPerSec !== undefined) {
        tpsHist = mergeHistograms(tpsHist, entry.tokensPerSec);
      }
    }
  }

  return {
    outputTokens,
    turns,
    activeHosts: hosts.size,
    medianTokensPerSec: histogramQuantile(tpsHist, HISTOGRAM_SPECS.tokensPerSec.bounds, 0.5),
  };
};

interface ShareAcc {
  readonly day: string;
  readonly model: string;
  readonly harness: string;
  readonly sessionStart: AgentUsageEntry["sessionStart"];
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  readonly hosts: Set<string>;
}

const collectDayModelHosts = (
  reports: ReadonlyArray<TelemetryReport>,
  filter: TelemetryQueryFilter
): Map<string, Set<string>> => {
  const dayModelHosts = new Map<string, Set<string>>();

  for (const report of reports) {
    if (!isHourlyReport(report)) continue;
    const day = report.hour.slice(0, 10);

    for (const entry of matchingUsage(report, filter)) {
      addDimensionHost(dayModelHosts, `${day}|${entry.model}`, report.installationId);
    }
  }

  return dayModelHosts;
};

const addShareEntry = (
  acc: Map<string, ShareAcc>,
  day: string,
  model: string,
  entry: AgentUsageEntry,
  hostId: string
) => {
  const key = `${day}|${model}|${entry.harness}|${entry.sessionStart}`;
  let row = acc.get(key);

  if (row === undefined) {
    row = {
      day,
      model,
      harness: entry.harness,
      sessionStart: entry.sessionStart,
      turns: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      hosts: new Set(),
    };
    acc.set(key, row);
  }

  row.turns += entry.turns;
  row.inputTokens += entry.inputTokens;
  row.outputTokens += entry.outputTokens;
  row.cacheReadTokens += entry.cacheReadTokens;
  row.cacheWriteTokens += entry.cacheWriteTokens;
  row.hosts.add(hostId);
};

const computeDailyModelShare = (
  reports: ReadonlyArray<TelemetryReport>,
  filter: TelemetryQueryFilter
): ReadonlyArray<DailyModelShareRow> => {
  const minHosts = filter.minHosts ?? 1;
  const dayModelHosts = collectDayModelHosts(reports, filter);
  const acc = new Map<string, ShareAcc>();

  for (const report of reports) {
    if (!isHourlyReport(report)) continue;
    const day = report.hour.slice(0, 10);

    for (const entry of matchingUsage(report, filter)) {
      const hostCount = dayModelHosts.get(`${day}|${entry.model}`)?.size ?? 0;
      const model = hostCount < minHosts ? OTHER_BUCKET : entry.model;

      addShareEntry(acc, day, model, entry, report.installationId);
    }
  }

  return [...acc.values()]
    .map((row) => ({
      day: row.day,
      model: row.model,
      harness: row.harness,
      sessionStart: row.sessionStart,
      turns: row.turns,
      inputTokens: row.inputTokens,
      outputTokens: row.outputTokens,
      cacheReadTokens: row.cacheReadTokens,
      cacheWriteTokens: row.cacheWriteTokens,
      activeHosts: row.hosts.size,
    }))
    .sort((a, b) => a.day.localeCompare(b.day) || b.outputTokens - a.outputTokens);
};

const collectHostTokensByDay = (
  reports: ReadonlyArray<TelemetryReport>,
  filter: TelemetryQueryFilter
): Map<string, Map<string, Map<string, number>>> => {
  const byDay = new Map<string, Map<string, Map<string, number>>>();

  for (const report of reports) {
    if (!isHourlyReport(report)) continue;
    const day = report.hour.slice(0, 10);
    let hosts = byDay.get(day);

    if (hosts === undefined) {
      hosts = new Map();
      byDay.set(day, hosts);
    }

    for (const entry of matchingUsage(report, filter)) {
      let models = hosts.get(report.installationId);

      if (models === undefined) {
        models = new Map();
        hosts.set(report.installationId, models);
      }

      models.set(entry.model, (models.get(entry.model) ?? 0) + entry.outputTokens);
    }
  }

  return byDay;
};

const topModelForHost = (models: Map<string, number>): string => {
  let topModel = OTHER_BUCKET;
  let topTokens = -1;

  for (const [model, tokens] of models) {
    if (tokens > topTokens) {
      topTokens = tokens;
      topModel = model;
    }
  }

  return topModel;
};

const computeDayReachAndPreference = (
  day: string,
  hosts: Map<string, Map<string, number>>,
  minHosts: number,
  out: Array<ModelReachPreferenceRow>
) => {
  const totalHosts = hosts.size;

  if (totalHosts === 0) return;

  const reach = new Map<string, Set<string>>();
  const preferred = new Map<string, number>();

  for (const [hostId, models] of hosts) {
    for (const model of models.keys()) addDimensionHost(reach, model, hostId);
    const topModel = topModelForHost(models);

    preferred.set(topModel, (preferred.get(topModel) ?? 0) + 1);
  }

  const foldedReach = new Map<string, Set<string>>();
  const foldedPreferred = new Map<string, number>();

  for (const [model, hostSet] of reach) {
    const bucket = hostSet.size < minHosts ? OTHER_BUCKET : model;

    for (const hostId of hostSet) addDimensionHost(foldedReach, bucket, hostId);
    foldedPreferred.set(bucket, (foldedPreferred.get(bucket) ?? 0) + (preferred.get(model) ?? 0));
  }

  for (const [model, hostSet] of foldedReach) {
    const prefCount = foldedPreferred.get(model) ?? 0;

    out.push({
      day,
      model,
      activeHosts: hostSet.size,
      totalHosts,
      reachShare: hostSet.size / totalHosts,
      preferredHosts: prefCount,
      preferenceShare: prefCount / totalHosts,
    });
  }
};

const computeReachAndPreference = (
  reports: ReadonlyArray<TelemetryReport>,
  filter: TelemetryQueryFilter
): ReadonlyArray<ModelReachPreferenceRow> => {
  const minHosts = filter.minHosts ?? 1;
  const byDay = collectHostTokensByDay(reports, filter);
  const out: Array<ModelReachPreferenceRow> = [];

  for (const [day, hosts] of [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    computeDayReachAndPreference(day, hosts, minHosts, out);
  }

  return out;
};

interface SpeedAcc {
  readonly model: string;
  readonly harness: string;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  tps: FixedHistogram;
  ttft: FixedHistogram;
  readonly hosts: Set<string>;
}

const computeModelSpeed = (
  reports: ReadonlyArray<TelemetryReport>,
  filter: TelemetryQueryFilter
): ReadonlyArray<ModelSpeedRow> => {
  const minHosts = filter.minHosts ?? 1;
  const acc = new Map<string, SpeedAcc>();

  for (const report of reports) {
    if (!isHourlyReport(report)) continue;

    for (const entry of matchingUsage(report, filter)) {
      const key = `${entry.harness}|${entry.model}`;
      let row = acc.get(key);

      if (row === undefined) {
        row = {
          model: entry.model,
          harness: entry.harness,
          turns: 0,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          tps: emptyHistogram(HISTOGRAM_SPECS.tokensPerSec.bounds),
          ttft: emptyHistogram(HISTOGRAM_SPECS.ttftMs.bounds),
          hosts: new Set(),
        };
        acc.set(key, row);
      }

      row.turns += entry.turns;
      row.inputTokens += entry.inputTokens;
      row.outputTokens += entry.outputTokens;
      row.cacheReadTokens += entry.cacheReadTokens;
      row.cacheWriteTokens += entry.cacheWriteTokens;

      if (entry.tokensPerSec !== undefined) row.tps = mergeHistograms(row.tps, entry.tokensPerSec);

      if (entry.ttftMs !== undefined) row.ttft = mergeHistograms(row.ttft, entry.ttftMs);
      row.hosts.add(report.installationId);
    }
  }

  return [...acc.values()]
    .flatMap((row) =>
      row.hosts.size < minHosts
        ? []
        : [
            {
              model: row.model,
              harness: row.harness,
              turns: row.turns,
              inputTokens: row.inputTokens,
              outputTokens: row.outputTokens,
              cacheReadTokens: row.cacheReadTokens,
              cacheWriteTokens: row.cacheWriteTokens,
              medianTokensPerSec: histogramQuantile(
                row.tps,
                HISTOGRAM_SPECS.tokensPerSec.bounds,
                0.5
              ),
              medianTtftMs: histogramQuantile(row.ttft, HISTOGRAM_SPECS.ttftMs.bounds, 0.5),
              activeHosts: row.hosts.size,
            },
          ]
    )
    .sort((a, b) => b.outputTokens - a.outputTokens);
};

const addDimensionHost = (map: Map<string, Set<string>>, bucket: string, hostId: string) => {
  let set = map.get(bucket);

  if (set === undefined) {
    set = new Set();
    map.set(bucket, set);
  }

  set.add(hostId);
};

const flushDimension = (
  dimension: EnvironmentMixDimension,
  buckets: Map<string, Set<string>>,
  minHosts: number,
  out: Array<EnvironmentMixRow>
) => {
  const folded = new Map<string, Set<string>>();
  const allHosts = new Set<string>();

  for (const [bucket, hosts] of buckets) {
    for (const h of hosts) allHosts.add(h);
    const targetKey = hosts.size < minHosts ? OTHER_BUCKET : bucket;
    let target = folded.get(targetKey);

    if (target === undefined) {
      target = new Set();
      folded.set(targetKey, target);
    }

    for (const h of hosts) target.add(h);
  }

  const total = allHosts.size;

  if (total === 0) return;

  for (const [bucket, hosts] of [...folded.entries()].sort(([, a], [, b]) => b.size - a.size)) {
    out.push({ dimension, bucket, activeHosts: hosts.size, share: hosts.size / total });
  }
};

const computeEnvironmentMix = (
  reports: ReadonlyArray<TelemetryReport>,
  filter: TelemetryQueryFilter
): ReadonlyArray<EnvironmentMixRow> => {
  const minHosts = filter.minHosts ?? 1;
  const byOs = new Map<string, Set<string>>();
  const byPerf = new Map<string, Set<string>>();
  const byHarness = new Map<string, Set<string>>();

  for (const report of reports) {
    if (report.processKind !== "daemon") continue;
    addDimensionHost(byOs, report.environment.os, report.installationId);
    addDimensionHost(byPerf, report.environment.performanceClass, report.installationId);

    for (const h of report.environment.harnesses) {
      addDimensionHost(byHarness, h.harness, report.installationId);
    }
  }

  const out: Array<EnvironmentMixRow> = [];

  flushDimension("harness", byHarness, minHosts, out);
  flushDimension("os", byOs, minHosts, out);
  flushDimension("performanceClass", byPerf, minHosts, out);

  return out;
};

interface BudgetAcc {
  readonly bucketTime: string;
  readonly channel: HourlyTelemetryReport["channel"];
  readonly appVersion: string;
  readonly performanceClass: HourlyTelemetryReport["environment"]["performanceClass"];
  ws: FixedHistogram;
  frame: FixedHistogram;
  mem: FixedHistogram;
  cpu: FixedHistogram;
  sampleReports: number;
}

const computePerformanceBudgets = (
  reports: ReadonlyArray<TelemetryReport>
): ReadonlyArray<PerformanceBudgetRow> => {
  const acc = new Map<string, BudgetAcc>();

  for (const report of reports) {
    if (!isHourlyReport(report)) continue;
    const key = `${report.hour}|${report.channel}|${report.appVersion}|${report.environment.performanceClass}`;
    let row = acc.get(key);

    if (row === undefined) {
      row = {
        bucketTime: report.hour,
        channel: report.channel,
        appVersion: report.appVersion,
        performanceClass: report.environment.performanceClass,
        ws: emptyHistogram(HISTOGRAM_SPECS.workspaceSwitchMs.bounds),
        frame: emptyHistogram(HISTOGRAM_SPECS.frameBudgetMs.bounds),
        mem: emptyHistogram(HISTOGRAM_SPECS.memoryMb.bounds),
        cpu: emptyHistogram(HISTOGRAM_SPECS.cpuPct.bounds),
        sampleReports: 0,
      };
      acc.set(key, row);
    }

    if (report.histograms.workspaceSwitchMs !== undefined) {
      row.ws = mergeHistograms(row.ws, report.histograms.workspaceSwitchMs);
    }

    if (report.histograms.frameBudgetMs !== undefined) {
      row.frame = mergeHistograms(row.frame, report.histograms.frameBudgetMs);
    }

    if (report.histograms.memoryMb !== undefined) {
      row.mem = mergeHistograms(row.mem, report.histograms.memoryMb);
    }

    if (report.histograms.cpuPct !== undefined) {
      row.cpu = mergeHistograms(row.cpu, report.histograms.cpuPct);
    }

    row.sampleReports += 1;
  }

  return [...acc.values()]
    .map((row) => ({
      bucketTime: row.bucketTime,
      channel: row.channel,
      appVersion: row.appVersion,
      performanceClass: row.performanceClass,
      p50WorkspaceSwitchMs: histogramQuantile(
        row.ws,
        HISTOGRAM_SPECS.workspaceSwitchMs.bounds,
        0.5
      ),
      p95WorkspaceSwitchMs: histogramQuantile(
        row.ws,
        HISTOGRAM_SPECS.workspaceSwitchMs.bounds,
        0.95
      ),
      p50FrameBudgetMs: histogramQuantile(row.frame, HISTOGRAM_SPECS.frameBudgetMs.bounds, 0.5),
      p95FrameBudgetMs: histogramQuantile(row.frame, HISTOGRAM_SPECS.frameBudgetMs.bounds, 0.95),
      p50MemoryMb: histogramQuantile(row.mem, HISTOGRAM_SPECS.memoryMb.bounds, 0.5),
      p95MemoryMb: histogramQuantile(row.mem, HISTOGRAM_SPECS.memoryMb.bounds, 0.95),
      p50CpuPct: histogramQuantile(row.cpu, HISTOGRAM_SPECS.cpuPct.bounds, 0.5),
      p95CpuPct: histogramQuantile(row.cpu, HISTOGRAM_SPECS.cpuPct.bounds, 0.95),
      sampleReports: row.sampleReports,
    }))
    .sort((a, b) => a.bucketTime.localeCompare(b.bucketTime));
};

const computeFeatureAdoption = (
  reports: ReadonlyArray<TelemetryReport>
): ReadonlyArray<FeatureAdoptionRow> => {
  const counts = new Map<FeatureKey, { total: number; hosts: Set<string> }>();

  for (const report of reports) {
    if (!isHourlyReport(report)) continue;

    for (const row of report.features) {
      let entry = counts.get(row.feature);

      if (entry === undefined) {
        entry = { total: 0, hosts: new Set() };
        counts.set(row.feature, entry);
      }

      entry.total += row.count;
      entry.hosts.add(report.installationId);
    }
  }

  return [...counts.entries()]
    .map(([feature, data]) => ({
      feature,
      totalCount: data.total,
      activeHosts: data.hosts.size,
    }))
    .sort((a, b) => b.activeHosts - a.activeHosts || b.totalCount - a.totalCount);
};

const computeOnboardingFunnel = (
  reports: ReadonlyArray<TelemetryReport>
): ReadonlyArray<OnboardingFunnelRow> => {
  const byMilestone = new Map<OnboardingMilestone, Set<string>>(
    ONBOARDING_MILESTONES.map((milestone) => [milestone, new Set()])
  );

  for (const report of reports) {
    if (!isHourlyReport(report)) continue;

    for (const milestone of report.onboarding) {
      byMilestone.get(milestone)?.add(report.installationId);
    }
  }

  return ONBOARDING_MILESTONES.map((milestone) => ({
    milestone,
    hosts: byMilestone.get(milestone)?.size ?? 0,
  }));
};

const computeReliability = (
  reports: ReadonlyArray<TelemetryReport>
): ReadonlyArray<ReliabilityRow> => {
  const counts = new Map<ErrorTag, { total: number; hosts: Set<string> }>();

  for (const report of reports) {
    if (!isHourlyReport(report)) continue;

    for (const row of report.errors) {
      let entry = counts.get(row.tag);

      if (entry === undefined) {
        entry = { total: 0, hosts: new Set() };
        counts.set(row.tag, entry);
      }

      entry.total += row.count;
      entry.hosts.add(report.installationId);
    }
  }

  return [...counts.entries()]
    .map(([tag, data]) => ({
      tag,
      totalCount: data.total,
      affectedHosts: data.hosts.size,
    }))
    .sort((a, b) => b.totalCount - a.totalCount);
};

/** Creates an in-memory `TelemetryQuerySource` backed by synthetic or captured `TelemetryReport`s. */
export const createFixtureQuerySource = (
  reports: ReadonlyArray<TelemetryReport>
): TelemetryQuerySource => ({
  headline: async (filter): Promise<HeadlineSummary> => {
    const bounds = resolveBounds(reports, filter);

    const current = summarizePeriod(
      inWindow(reports, filter, bounds.startMs, bounds.endMs),
      filter
    );

    const previous = summarizePeriod(
      inWindow(reports, filter, bounds.prevStartMs, bounds.startMs),
      filter
    );

    return {
      outputTokens: current.outputTokens,
      turns: current.turns,
      activeHosts: current.activeHosts,
      medianTokensPerSec: current.medianTokensPerSec,
      previousOutputTokens: previous.outputTokens,
      previousTurns: previous.turns,
      previousActiveHosts: previous.activeHosts,
      previousMedianTokensPerSec: previous.medianTokensPerSec,
    };
  },
  dailyModelShare: async (filter) => {
    const bounds = resolveBounds(reports, filter);

    return computeDailyModelShare(inWindow(reports, filter, bounds.startMs, bounds.endMs), filter);
  },
  reachAndPreference: async (filter) => {
    const bounds = resolveBounds(reports, filter);

    return computeReachAndPreference(
      inWindow(reports, filter, bounds.startMs, bounds.endMs),
      filter
    );
  },
  modelSpeed: async (filter) => {
    const bounds = resolveBounds(reports, filter);

    return computeModelSpeed(inWindow(reports, filter, bounds.startMs, bounds.endMs), filter);
  },
  environmentMix: async (filter) => {
    const bounds = resolveBounds(reports, filter);

    return computeEnvironmentMix(inWindow(reports, filter, bounds.startMs, bounds.endMs), filter);
  },
  performanceBudgets: async (filter) => {
    const bounds = resolveBounds(reports, filter);

    return computePerformanceBudgets(inWindow(reports, filter, bounds.startMs, bounds.endMs));
  },
  featureAdoption: async (filter) => {
    const bounds = resolveBounds(reports, filter);

    return computeFeatureAdoption(inWindow(reports, filter, bounds.startMs, bounds.endMs));
  },
  onboardingFunnel: async (filter) => {
    const bounds = resolveBounds(reports, filter);

    return computeOnboardingFunnel(inWindow(reports, filter, bounds.startMs, bounds.endMs));
  },
  reliability: async (filter) => {
    const bounds = resolveBounds(reports, filter);

    return computeReliability(inWindow(reports, filter, bounds.startMs, bounds.endMs));
  },
});
