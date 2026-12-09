/**
 * OpenCode's `GET /api/experimental/usage/limits`, as Plan Limits: the OpenCode Go allowance's
 * rolling (five-hour), weekly and monthly meters. The server answers from its own sign-in;
 * `data` is null when the user isn't signed in to OpenCode's console.
 */
import { PlanLimit } from "@polaris/protocol";
import { Schema } from "effect";
import { isoFromEpochMillis } from "./resetEpoch.ts";

const Meter = Schema.Struct({
  /** 0–100. */
  percent: Schema.Number,
  limited: Schema.Boolean,
  /** Epoch milliseconds. */
  resetsAt: Schema.Number,
});

export const OpenCodeUsageLimits = Schema.Struct({
  go: Schema.optional(Schema.Struct({ rolling: Meter, weekly: Meter, monthly: Meter })),
});

export type OpenCodeUsageLimits = typeof OpenCodeUsageLimits.Type;

const WINDOWS = [
  { meter: "rolling", kind: "five-hour", minutes: 300 },
  { meter: "weekly", kind: "weekly", minutes: 10_080 },
  { meter: "monthly", kind: "monthly", minutes: null },
] as const;

/** One Plan Limit per Go meter; none without a Go allowance (budgets are spend, not windows). */
export const fromUsageLimits = (
  limits: OpenCodeUsageLimits,
  observedAt: string
): ReadonlyArray<PlanLimit> => {
  const go = limits.go;

  if (go === undefined) return [];

  return WINDOWS.map(({ meter, kind, minutes }) => {
    const { percent, limited, resetsAt } = go[meter];

    return PlanLimit.make({
      provider: "opencode",
      account: null,
      source: "harness",
      harness: "opencode",
      kind,
      scope: null,
      windowMinutes: minutes,
      usedPercent: Math.min(100, Math.max(0, percent)),
      status: limited || percent >= 100 ? "reached" : "ok",
      resetsAt: isoFromEpochMillis(resetsAt),
      observedAt,
      plan: "go",
    });
  });
};
