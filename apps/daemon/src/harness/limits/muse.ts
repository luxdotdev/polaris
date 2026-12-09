import { PlanLimit } from "@polaris/protocol";
import { Option, Schema } from "effect";
import { isoFromEpochMillis } from "./resetEpoch.ts";

const EpochMillis = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 8_640_000_000_000_000 })
);

const Meter = Schema.Struct({
  resetsAtMs: EpochMillis,
  usedPercent: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});

const MuseUsage = Schema.fromJsonString(
  Schema.Struct({
    schemaVersion: Schema.Literal(1),
    allowance: Schema.NullOr(
      Schema.Struct({
        asOfMs: EpochMillis,
        tier: Schema.NonEmptyString,
        weekly: Meter,
        window: Meter,
      })
    ),
  })
);

const decode = Schema.decodeUnknownOption(MuseUsage);

/** Parse the CLI's v1 allowance only. The CLI leaves the exact short-window duration out. */
export const musePlanLimits = (stdout: string): ReadonlyArray<PlanLimit> => {
  const allowance = Option.getOrNull(decode(stdout))?.allowance;

  if (allowance == null) return [];
  const observedAt = isoFromEpochMillis(allowance.asOfMs);

  if (observedAt === null) return [];

  const plan = allowance.tier
    .replace(/^Muse Code /, "")
    .replace(/(?:^| )Usage$/, "")
    .trim();

  const window = (kind: string, windowMinutes: number | null, meter: typeof Meter.Type) =>
    PlanLimit.make({
      provider: "muse",
      harness: "muse",
      source: "harness",
      account: null,
      scope: null,
      kind,
      windowMinutes,
      usedPercent: Math.min(100, meter.usedPercent),
      status: meter.usedPercent >= 100 ? "reached" : "ok",
      resetsAt: isoFromEpochMillis(meter.resetsAtMs),
      observedAt,
      plan: plan || allowance.tier,
    });

  return [window("five-hour", null, allowance.window), window("weekly", 10_080, allowance.weekly)];
};
