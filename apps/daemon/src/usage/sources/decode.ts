import {
  PlanLimit,
  planLimitKey,
  planLimitKindForWindow,
  codexBarProviderHarness,
} from "@polaris/protocol";
import { Array as Arr, Option, Schema } from "effect";
import type { PlanLimitObservation } from "../../services.ts";
import { accountIdentity, Identity } from "./identity.ts";

const nullable = <S extends Schema.Constraint>(schema: S) =>
  Schema.optionalKey(Schema.NullOr(schema));

const decodeAgy = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      status: Schema.Literal("SUCCESS"),
      command: Schema.Struct({
        data: Schema.Struct({
          ...Identity.fields,
          identity: nullable(Identity),
          groups: Schema.Array(
            Schema.Struct({
              name: Schema.String,
              buckets: Schema.Array(Schema.Json),
            })
          ),
        }),
      }),
    })
  )
);

const bucketSchema = Schema.Struct({
  window: Schema.Literals(["5h", "weekly"]),
  remaining_fraction: Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 })),
  reset_time: nullable(Schema.String),
});

const decodeBucket = Schema.decodeUnknownOption(bucketSchema);

const iso = (value: string | null | undefined) => {
  const ms = Date.parse(value ?? "");

  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};

const epochReset = (value: string | null) => value?.startsWith("1970-01-01T") ?? false;

const status = (used: number): PlanLimit["status"] => (used >= 100 ? "reached" : "ok");

const agyBucket = (raw: Schema.Json, scope: string, account: string | null, observedAt: string) => {
  const bucket = decodeBucket(raw);

  if (Option.isNone(bucket)) return [];
  const { remaining_fraction, reset_time, window } = bucket.value;
  const windowMinutes = window === "5h" ? 300 : 10_080;
  const usedPercent = (1 - remaining_fraction) * 100;
  const resetsAt = iso(reset_time);

  return [
    PlanLimit.make({
      provider: "antigravity",
      harness: "antigravity",
      account,
      source: "harness",
      scope,
      kind: planLimitKindForWindow(windowMinutes, window),
      windowMinutes,
      usedPercent,
      status: status(usedPercent),
      resetsAt: epochReset(resetsAt) ? null : resetsAt,
      observedAt,
      plan: null,
    }),
  ];
};

/** The most used bucket represents each group/window when the CLI reports more than one. */
export const agyLimits = (text: string, observedAt: string): ReadonlyArray<PlanLimit> => {
  const decoded = decodeAgy(text);

  if (Option.isNone(decoded)) return [];
  const { data } = decoded.value.command;
  const { account, label } = accountIdentity("antigravity", data.identity ?? null, data);
  const byKey = new Map<string, PlanLimit>();

  for (const group of data.groups) {
    const scope = label(group.name);

    if (scope === null) continue;

    for (const limit of group.buckets.flatMap((bucket) =>
      agyBucket(bucket, scope, account, observedAt)
    )) {
      const key = planLimitKey(limit);

      if ((byKey.get(key)?.usedPercent ?? -1) < (limit.usedPercent ?? -1)) byKey.set(key, limit);
    }
  }

  return [...byKey.values()];
};

const Window = Schema.Struct({
  usedPercent: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  windowMinutes: nullable(Schema.Int.check(Schema.isGreaterThan(0))),
  resetsAt: nullable(Schema.String),
  isSyntheticPlaceholder: nullable(Schema.Boolean),
});

const decodeWindow = Schema.decodeUnknownOption(Window);

const Extra = Schema.Struct({
  id: Schema.String,
  title: Schema.optionalKey(Schema.NullOr(Schema.String)),
  window: Schema.Json,
});

const decodeExtra = Schema.decodeUnknownOption(Extra);

const Provider = Schema.Struct({
  provider: Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9_-]{0,63}$/)),
  error: Schema.optionalKey(Schema.Json),
  usage: nullable(
    Schema.Struct({
      ...Identity.fields,
      identity: nullable(Identity),
      loginMethod: nullable(Schema.String),
      updatedAt: nullable(Schema.String),
      primary: Schema.optionalKey(Schema.Json),
      secondary: Schema.optionalKey(Schema.Json),
      tertiary: Schema.optionalKey(Schema.Json),
      extraRateWindows: nullable(Schema.Array(Schema.Json)),
    })
  ),
});

const decodeProvider = Schema.decodeUnknownOption(Provider);

const decodeCodexBar = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(Schema.Json)));

type RateWindow = Pick<
  PlanLimit,
  "usedPercent" | "status" | "windowMinutes" | "resetsAt" | "kind" | "scope"
>;

const rateWindow = (
  raw: Schema.Json | undefined,
  id: string,
  scope: string | null
): ReadonlyArray<RateWindow> => {
  const result = decodeWindow(raw);

  if (Option.isNone(result) || result.value.isSyntheticPlaceholder === true) return [];
  const resetsAt = iso(result.value.resetsAt);

  if (epochReset(resetsAt)) return [];
  const windowMinutes = result.value.windowMinutes ?? null;
  const usedPercent = Math.min(result.value.usedPercent, 100);

  return [
    {
      usedPercent,
      status: status(usedPercent),
      windowMinutes,
      resetsAt,
      scope,
      kind: planLimitKindForWindow(windowMinutes, id),
    },
  ];
};

interface CodexBarSnapshot {
  readonly limits: ReadonlyArray<PlanLimit>;
  readonly noFiveHour: PlanLimitObservation | null;
}

const noSessionWindow = (windows: ReadonlyArray<Schema.Json | undefined>) => {
  const available = windows.flatMap((window) => (window == null ? [] : [decodeWindow(window)]));

  return available.every(
    (window) =>
      Option.isSome(window) &&
      (window.value.isSyntheticPlaceholder === true ||
        (window.value.windowMinutes != null && window.value.windowMinutes !== 300))
  );
};

const ultraWindow = (window: RateWindow) =>
  window.kind !== "five-hour" &&
  !(window.kind === "primary" && window.scope === null && window.windowMinutes === null);

const codexBarProvider = (raw: Schema.Json, polledAt: string): ReadonlyArray<CodexBarSnapshot> => {
  const result = decodeProvider(raw);

  if (Option.isNone(result)) return [];
  const { provider, usage, error } = result.value;

  if (usage == null || error != null) return [];
  const { account, label } = accountIdentity(provider, usage.identity ?? null, usage);

  if (label(provider) === null) return [];
  const updated = iso(usage.updatedAt) ?? polledAt;
  const observedAt = Date.parse(updated) > Date.parse(polledAt) ? polledAt : updated;
  const labelPlan = label(usage.loginMethod ?? "");
  const plan = provider === "claude" && labelPlan === "Claude Max 20x" ? "ultra" : labelPlan;
  const source = "codexbar";

  const extras = (usage.extraRateWindows ?? []).map((rawExtra) => decodeExtra(rawExtra));

  const extra = extras.flatMap((parsed) => {
    if (Option.isNone(parsed)) return [];
    const id = label(parsed.value.id);
    // A title such as "Fable only" names the Model; the id is CodexBar's internal key.
    const title = label(parsed.value.title?.replace(/\s+only$/i, "") ?? "");

    return id === null ? [] : rateWindow(parsed.value.window, id, title ?? id);
  });

  const rates = [
    ...rateWindow(usage.primary, "primary", null),
    ...rateWindow(usage.secondary, "secondary", null),
    ...rateWindow(usage.tertiary, "tertiary", null),
    ...extra,
  ];

  const ultraWeekly =
    provider === "claude" &&
    plan === "ultra" &&
    rates.some((rate) => rate.windowMinutes === 10_080);

  const limits = (ultraWeekly ? rates.filter(ultraWindow) : rates).map((window) =>
    PlanLimit.make({
      ...window,
      provider,
      account,
      harness: codexBarProviderHarness(provider),
      source,
      plan,
      observedAt,
    })
  );

  const windows = [
    usage.primary,
    usage.secondary,
    usage.tertiary,
    ...Arr.getSomes(extras).map((entry) => entry.window),
  ];

  const complete = extras.every(Option.isSome) && noSessionWindow(windows);

  const hasSnapshot =
    limits.length > 0 ||
    windows.some((rawWindow) =>
      Option.exists(
        decodeWindow(rawWindow),
        (window) => window.windowMinutes === 300 && window.isSyntheticPlaceholder === true
      )
    );

  const absent = ultraWeekly || (complete && hasSnapshot);

  return [{ limits, noFiveHour: absent ? { provider, account, observedAt, source } : null }];
};

export const codexBarSnapshots = (
  text: string,
  polledAt: string
): ReadonlyArray<CodexBarSnapshot> =>
  Option.getOrElse(decodeCodexBar(text), () => []).flatMap((raw) =>
    codexBarProvider(raw, polledAt)
  );
