/** Display names and series colours for the dashboards' buckets. */
import { harnessEntry } from "@polaris/protocol";
import type {
  ErrorTag,
  FeatureKey,
  OnboardingMilestone,
  SessionStartKind,
} from "@polaris/telemetry";
import { harnessHueSlug } from "@polaris/ui/tokens";

export const harnessName = (kind: string): string =>
  kind === "custom" ? "Custom" : (harnessEntry(kind)?.name ?? kind);

/** A Model's series colour follows its Harness hue (DESIGN.md, Product telemetry); Other is faint. */
export const harnessColor = (kind: string): string => {
  const slug = harnessHueSlug(kind);

  return slug === null ? "var(--color-text-faint)" : `var(--color-harness-${slug})`;
};

const PERFORMANCE_CLASS_NAMES = new Map([
  ["low", "Low"],
  ["mid", "Mid"],
  ["high", "High"],
]);

const CHANNEL_DISPLAY = new Map([
  ["stable", "Stable"],
  ["nightly", "Nightly"],
]);

/** A Performance Class bucket's name; an unknown bucket (Other) shows as it came. */
export const performanceClassName = (bucket: string): string =>
  PERFORMANCE_CLASS_NAMES.get(bucket) ?? bucket;

export const channelName = (bucket: string): string => CHANNEL_DISPLAY.get(bucket) ?? bucket;

export const MILESTONE_LABELS: Readonly<Record<OnboardingMilestone, string>> = {
  installed: "Installed",
  "first-host": "First Host",
  "first-workspace": "First Workspace",
  "first-session": "First Agent Session",
  "first-turn-completed": "First completed Turn",
  "returned-second-day": "Returned on a second day",
};

/** Feature keys as the app names them; the key itself is shown under it. */
export const featureLabel = (feature: FeatureKey): string =>
  feature
    .split("-")
    .map((word, i) => (i === 0 ? word.charAt(0).toUpperCase() + word.slice(1) : word))
    .join(" ");

export const tagLabel = (tag: ErrorTag): string => tag;

export const SESSION_START_LABELS: Readonly<Record<SessionStartKind, string>> = {
  interactive: "Interactive",
  "constellation-worker": "Constellation worker",
  reviewer: "Reviewer",
  "loop-sweep": "Loop or sweep",
  "remote-agent": "Remote agent",
  extension: "Extension",
};
