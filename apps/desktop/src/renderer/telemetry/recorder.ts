/**
 * What the renderer measures for the Desktop App's own Telemetry Reports (ADR 0142, ENG-1384):
 * counts kept here and handed to main in one batch, at most once a minute and only when dirty.
 */
import type { FeatureKey, OnboardingMilestone } from "@polaris/telemetry/schema";
import type { ViewId } from "../../shared/views.ts";
import type { ClientTelemetryBatch } from "../../shared/telemetryContract.ts";
import type { AppState } from "../store/store.ts";

export const VIEW_FEATURES: Readonly<Record<ViewId, FeatureKey>> = {
  orchestrate: "orchestrator",
  review: "review",
  edit: "editor",
  data: "data",
  traces: "traces",
  requests: "requests",
  vulnerabilities: "vulnerabilities",
  exposure: "exposure",
};

const MAX_SAMPLES = 1000;

const ended = (state: string) => state === "idle" || state === "dormant";

/** The funnel milestones this Client can see in its store; main fires each once. */
export const milestonesIn = (state: AppState): ReadonlyArray<OnboardingMilestone> => {
  const models = Object.values(state.hostModels);
  const sessions = models.flatMap((m) => [...m.sessions.values()].map((e) => e.session));
  const found: Array<OnboardingMilestone> = [];

  if (state.hosts.some((h) => h.status.state === "connected")) found.push("first-host");

  if (models.some((m) => m.workspaces.size > 0)) found.push("first-workspace");

  if (sessions.length > 0) found.push("first-session");

  if (sessions.some((s) => s.turnCount >= 2 || (s.turnCount >= 1 && ended(s.state))))
    found.push("first-turn-completed");

  return found;
};

export const createRecorder = () => {
  let switches: Array<number> = [];
  let frames: Array<number> = [];
  let longTasks = 0;
  let features = new Map<FeatureKey, number>();
  const known = new Set<OnboardingMilestone>();
  let fresh: Array<OnboardingMilestone> = [];
  let hostCount = 0;
  let dirty = false;

  const mark = () => {
    dirty = true;
  };

  return {
    workspaceSwitch: (ms: number) => {
      if (switches.length < MAX_SAMPLES) switches.push(ms);
      mark();
    },
    longFrame: (ms: number) => {
      if (frames.length < MAX_SAMPLES) frames.push(ms);
      mark();
    },
    longTask: () => {
      longTasks += 1;
      mark();
    },
    feature: (feature: FeatureKey) => {
      features.set(feature, (features.get(feature) ?? 0) + 1);
      mark();
    },
    /** Only news marks the batch dirty: a store update that finds nothing new costs nothing. */
    milestones: (seen: ReadonlyArray<OnboardingMilestone>) => {
      for (const milestone of seen) {
        if (known.has(milestone)) continue;
        known.add(milestone);
        fresh.push(milestone);
        mark();
      }
    },
    hosts: (count: number) => {
      hostCount = count;
    },
    dirty: () => dirty,
    /** The batch since the last take; a milestone goes in one batch only. */
    take: (): ClientTelemetryBatch => {
      const batch: ClientTelemetryBatch = {
        workspaceSwitchMs: switches,
        longFrames: frames,
        longTasks,
        features: [...features].map(([feature, count]) => ({ feature, count })),
        milestones: fresh,
        hostCount,
      };

      switches = [];
      frames = [];
      longTasks = 0;
      features = new Map();
      fresh = [];
      dirty = false;

      return batch;
    },
  };
};

export type Recorder = ReturnType<typeof createRecorder>;
