import {
  isKnownHarness,
  PlanLimitStatus,
  planLimitKindForWindow,
  type PlanLimit,
} from "@polaris/protocol";
import { DateTime, Option, Schema } from "effect";
import {
  AGY_GROUPS,
  CODEXBAR_PROVIDERS,
  EXTRA_WINDOWS,
  PLANS,
} from "../../usage/sources/labels.ts";

const nativePlans = new Set(["go", "prolite", "proplus"]);

const nativeScopes = new Set(["GPT-5.3 Spark", "gpt-5.3-codex-spark", "codex-spark"]);

const windowKinds = new Set([
  "five-hour",
  "weekly",
  "daily",
  "monthly",
  "primary",
  "secondary",
  "tertiary",
  "extra",
]);

const isAccountHash = Schema.is(Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)));

const isWindowMinutes = Schema.is(Schema.Int.check(Schema.isGreaterThan(0)));

const isUsedPercent = Schema.is(
  Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 100 }))
);

const isStatus = Schema.is(PlanLimitStatus);

const decodeTimestamp = Schema.decodeUnknownOption(Schema.DateTimeUtcFromString);

export const snapshotTimestamp = (value: string | null) =>
  Option.getOrNull(Option.map(decodeTimestamp(value), DateTime.formatIso));

export const knownProvider = (value: string) =>
  isKnownHarness(value) || CODEXBAR_PROVIDERS.has(value);

export const publicAccount = (value: string | null) => (isAccountHash(value) ? value : null);

export const publicPlan = (value: string | undefined) =>
  value !== undefined && (PLANS.has(value) || nativePlans.has(value)) ? value : null;

const publicScope = (value: string | null) => {
  if (
    value === null ||
    EXTRA_WINDOWS.has(value) ||
    AGY_GROUPS.has(value) ||
    nativeScopes.has(value)
  )
    return value;

  return "unrecognized model";
};

const publicKind = (value: string, minutes: number | null) => {
  if (windowKinds.has(value) || EXTRA_WINDOWS.has(value)) return value;
  const fallback = minutes === null ? "unrecognized window" : `${minutes}-minute`;

  return planLimitKindForWindow(minutes, fallback);
};

// The cache can include native Harness strings; no free-form labels go to the model.
export const publicWindow = (limit: PlanLimit) => {
  const windowMinutes = isWindowMinutes(limit.windowMinutes) ? limit.windowMinutes : null;

  return {
    kind: publicKind(limit.kind, windowMinutes),
    scope: publicScope(limit.scope),
    windowMinutes,
    usedPercent: isUsedPercent(limit.usedPercent) ? limit.usedPercent : null,
    status: isStatus(limit.status) ? limit.status : null,
    resetsAt: snapshotTimestamp(limit.resetsAt),
    fetchedAt: snapshotTimestamp(limit.observedAt),
  };
};
