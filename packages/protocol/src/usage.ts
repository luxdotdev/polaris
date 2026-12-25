/**
 * Usage and Plan Limits (CONTEXT.md). The Daemon reports tokens, and cost only
 * where the Harness reported one; Clients estimate the rest from a price list
 * and label it as an estimate. Plan Limits can also come from a tool the user
 * installed; Polaris never reads provider credentials (ADRs 0001 and 0128).
 */
import { Effect, Match, Schema, SchemaGetter, SchemaIssue } from "effect";
import { Timestamp } from "./domain.ts";
import { HarnessKind } from "./harnesses.ts";
import { SessionId } from "./ids.ts";
import { addedNullable, ModelId } from "./models.ts";
import { setting } from "./settings.ts";

/** Tokens, normalized across Harnesses: the four kinds a price list prices apart. */
export class TokenCounts extends Schema.Class<TokenCounts>("TokenCounts")({
  /** Input tokens neither read from nor written to the prompt cache. */
  input: Schema.Int,
  cacheRead: Schema.Int,
  cacheWrite: Schema.Int,
  /** Output tokens, reasoning included. */
  output: Schema.Int,
  /** The part of `output` spent on reasoning, where the Harness reports it (else 0). */
  reasoning: Schema.Int,
  /**
   * The part of `cacheWrite` cached for an hour rather than five minutes
   * (Claude), which is priced higher. Added later: absent decodes as 0.
   */
  cacheWrite1h: Schema.Int.pipe(Schema.withDecodingDefaultKey(Effect.succeed(0))),
}) {}

/**
 * The tokens of the requests whose prompt (input, cached or not) was longer
 * than `above`. Vendors price such a request entirely at long-context rates:
 * above 200k for some Claude Models, above 272k for OpenAI's.
 */
export class LongContextTokens extends Schema.Class<LongContextTokens>("LongContextTokens")({
  above: Schema.Int,
  tokens: TokenCounts,
}) {}

/** A cost the Harness itself reported, and the tokens it covers. */
export class ReportedCost extends Schema.Class<ReportedCost>("ReportedCost")({
  /** A subset of the bucket's tokens; Clients estimate the cost of the rest. */
  tokens: TokenCounts,
  usd: Schema.Number,
}) {}

/**
 * Usage in one hour, for one Harness, Model and Agent Session. Its key is
 * (`hour`, `harness`, `model`, `sessionId`): a newer bucket with the same key
 * replaces the older one.
 */
export class UsageBucket extends Schema.Class<UsageBucket>("UsageBucket")({
  /** The start of the hour, UTC. */
  hour: Timestamp,
  harness: HarnessKind,
  model: ModelId,
  /** The Agent Session the Usage ran in; null for Harness work outside Polaris. */
  sessionId: Schema.NullOr(SessionId),
  tokens: TokenCounts,
  /** Null when the Harness reported no cost for any of it. */
  reportedCost: Schema.NullOr(ReportedCost),
  /**
   * Long-context subsets of `tokens`, one per threshold the Daemon tracks
   * (200k and 272k), each counting only its long requests. Absent decodes as none.
   */
  longContext: Schema.Array(LongContextTokens).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([]))
  ),
}) {}

/** Added later: absent (an older Daemon, which always answered caught up) decodes as false. */
const indexingFlag = Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false)));

export class UsageReport extends Schema.Class<UsageReport>("UsageReport")({
  buckets: Schema.Array(UsageBucket),
  /** When the Daemon's index of the Harness logs last caught up; null before its first pass. */
  indexedAt: Schema.NullOr(Timestamp),
  /**
   * The Daemon is still reading logs (a first pass over large logs takes a
   * while): the buckets are what it has indexed so far. `usage.watch` sends a
   * `UsageChanged` whose `indexing` is false when it is done; query again then.
   */
  indexing: indexingFlag,
  /** The Daemon found the user-installed CodexBar CLI on this Host, whether or not it is enabled. */
  codexbarFound: Schema.Boolean.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(false)),
    Schema.withConstructorDefault(Effect.succeed(false))
  ),
}) {}

/** Unset uses CodexBar if found; only an explicit false disables it. */
export const codexBarEnabled = (found: boolean, setting: boolean | null | undefined): boolean =>
  found && setting !== false;

/** The Host has `usage.planLimitTools`; an older Daemon always asks the tools it finds. */
export const PLAN_LIMIT_TOOLS_CAPABILITY = "usage.plan-limit-tools";

export const PLAN_LIMIT_TOOLS_KEY = "usage.planLimitTools";

/** The tools run with the user's own sign-ins, so an agent can't turn them back on (V-29). */
export const PlanLimitToolsSetting = setting(Schema.Boolean, {
  description:
    "Run providers' own tools on this host, such as agy and CodexBar, to check plan limits. Off, none of them runs for limits.",
  default: true,
  userOnly: true,
});

/**
 * A Plan Limit's window as the Harness reports it: `five-hour` and `weekly`
 * today. Open, so a window a newer Daemon reports still decodes.
 */
export const PlanLimitKind = Schema.String;

export type PlanLimitKind = typeof PlanLimitKind.Type;

/** Maps known CodexBar provider ids to Polaris Harnesses, not every provider to a Harness. */
export const codexBarProviderHarness = (provider: string): HarnessKind | null =>
  Match.value(provider).pipe(
    Match.whenOr("codex", "claude", "antigravity", "cursor", "copilot", "opencode", (id) => id),
    Match.orElse(() => null)
  );

/** Uses the shared kinds for known lengths; keeps the source's kind for other windows. */
export const planLimitKindForWindow = (windowMinutes: number | null, fallback: string): string =>
  Match.value(windowMinutes).pipe(
    Match.when(300, () => "five-hour"),
    Match.when(10_080, () => "weekly"),
    Match.orElse(() => fallback)
  );

/** `warning` when the Harness says the limit is near, `reached` when it refuses work. */
export const PlanLimitStatus = Schema.Literals(["ok", "warning", "reached"]);

export type PlanLimitStatus = typeof PlanLimitStatus.Type;

const PlanLimitSource = Schema.Literals(["harness", "codexbar"]);

const PlanLimitData = Schema.Struct({
  /** The provider id; for Harness reports it is that Harness's id. */
  provider: Schema.String,
  /** Null for a provider without a corresponding Polaris Harness. */
  harness: Schema.NullOr(HarnessKind),
  /** Opaque Daemon-side account hash, or null; never an email or organization. */
  account: Schema.NullOr(Schema.String),
  source: PlanLimitSource,
  kind: PlanLimitKind,
  /** The Model (or family) the window is limited to, as the Harness names it; null for the whole plan. */
  scope: Schema.NullOr(Schema.String),
  /** The window's length, when the Harness says (300 for five hours). */
  windowMinutes: Schema.NullOr(Schema.Int),
  /** How much of the window is used, 0–100; null when the Harness reported only a status. */
  usedPercent: Schema.NullOr(Schema.Number),
  status: PlanLimitStatus,
  resetsAt: Schema.NullOr(Timestamp),
  /** When the Harness reported this value. */
  observedAt: Timestamp,
  /** The subscription as the Harness names it (`max`, `pro`, `plus`), when reported. */
  plan: Schema.NullOr(Schema.String),
  /** When the plan was observed, if it came from a different reading than the window. */
  planObservedAt: Schema.optionalKey(Timestamp),
  /**
   * On the whole-plan weekly window: the median share of it one full 5-hour
   * window used lately, from the Daemon's history of readings; null until it
   * has seen three finished 5-hour windows, and on every other window.
   */
  weeklyPerSession: Schema.NullOr(Schema.Number).pipe(
    Schema.withConstructorDefault(Effect.succeed(null))
  ),
});

const PlanLimitWire = PlanLimitData.mapFields((fields) => ({
  ...fields,
  provider: Schema.optionalKey(Schema.String),
  account: addedNullable(Schema.String),
  weeklyPerSession: addedNullable(Schema.Number),
  source: PlanLimitSource.pipe(Schema.withDecodingDefaultKey(Effect.succeed("harness"))),
}));

/**
 * The last known value of one Plan Limit window. Its key is (`provider`,
 * `account`, `kind`, `scope`). Clients can show its age from `observedAt`.
 */
export const PlanLimit = PlanLimitWire.pipe(
  Schema.decodeTo(PlanLimitData, {
    decode: SchemaGetter.transformEffect((reading) => {
      const provider = reading.provider ?? reading.harness;

      return provider === null
        ? Effect.fail(new SchemaIssue.InvalidValue({ message: "Missing provider" }))
        : Effect.succeed({ ...reading, provider });
    }),
    encode: SchemaGetter.passthroughSubtype<
      typeof PlanLimitWire.Type,
      typeof PlanLimitData.Encoded
    >(),
  })
);

export type PlanLimit = typeof PlanLimit.Type;

/** Identity shared by the Usage index, its history, and Clients. */
export const planLimitKey = (limit: Pick<PlanLimit, "provider" | "account" | "kind" | "scope">) =>
  JSON.stringify([limit.provider, limit.account, limit.kind, limit.scope]);

/** A known reset at or before `now`; a missing reset is not evidence of capacity. */
export const planLimitResetPassed = (reset: string | null | undefined, now: number) =>
  reset != null && Date.parse(reset) <= now;

type PlanReading = Pick<PlanLimit, "provider" | "plan" | "observedAt" | "planObservedAt">;

type WindowReading = PlanReading & Pick<PlanLimit, "kind" | "account">;

/** A named plan observation, independent of the windows measured alongside it. */
export const PlanEvidence = Schema.Struct({
  provider: Schema.String,
  account: Schema.NullOr(Schema.String),
  plan: Schema.String,
  observedAt: Timestamp,
});

export type PlanEvidence = typeof PlanEvidence.Type;

export const planEvidenceAt = (reading: PlanReading) =>
  reading.planObservedAt ?? reading.observedAt;

export const namedPlanEvidence = (reading: PlanReading & Pick<PlanLimit, "account">) =>
  reading.plan === null
    ? undefined
    : PlanEvidence.make({
        provider: reading.provider,
        account: reading.account,
        plan: reading.plan,
        observedAt: planEvidenceAt(reading),
      });

export const newerPlan = (next: PlanReading, previous: PlanReading) => {
  if (next.plan === null) return false;

  if (previous.plan === null) return true;
  const delta = Date.parse(planEvidenceAt(next)) - Date.parse(planEvidenceAt(previous));

  return (
    delta > 0 ||
    (delta === 0 &&
      next.provider === "claude" &&
      next.plan === "ultra" &&
      previous.plan !== "ultra")
  );
};

/** Keep the newest named plan for the same window without changing its observation's age. */
export const withPlanEvidence = (sample: PlanLimit, other: PlanLimit) =>
  newerPlan(other, sample)
    ? PlanLimit.make({ ...sample, plan: other.plan, planObservedAt: planEvidenceAt(other) })
    : sample;

/** Claude Ultra has no five-hour window. Use the newest named plan for each account (ADR 0130). */
export const claudePlanWindows = (
  limits: ReadonlyArray<WindowReading>,
  evidence: ReadonlyArray<PlanEvidence> = []
) => {
  const latest = new Map<string | null, PlanReading>();

  for (const plan of evidence) {
    if (plan.provider !== "claude") continue;
    const previous = latest.get(plan.account);

    if (previous === undefined || newerPlan(plan, previous)) latest.set(plan.account, plan);
  }

  for (const limit of limits) {
    if (limit.provider !== "claude" || limit.plan === null) continue;
    const previous = latest.get(limit.account);

    if (previous === undefined || newerPlan(limit, previous)) latest.set(limit.account, limit);
  }

  const ultraSince = (account: string | null) => {
    const plan = latest.get(account);

    return plan?.plan === "ultra" ? planEvidenceAt(plan) : null;
  };

  return {
    ultraSince,
    absent: (limit: WindowReading) =>
      limit.provider === "claude" &&
      limit.kind === "five-hour" &&
      ((limit.plan === "ultra" && planEvidenceAt(limit) === limit.observedAt) ||
        ultraSince(limit.account) !== null),
  };
};

export const planLimitWindowAbsent = (limits: ReadonlyArray<WindowReading>) =>
  claudePlanWindows(limits).absent;

/**
 * What `usage.watch` sends. Live only, not persisted or sequenced: Usage is a
 * rebuildable index over the Harness logs, never events in the store.
 */
export const UsageStreamItem = Schema.TaggedUnion({
  /** Buckets whose totals changed, each replacing the Client's bucket with the same key. */
  UsageChanged: {
    buckets: Schema.Array(UsageBucket),
    indexedAt: Timestamp,
    /**
     * A pass that takes a while is announced with `indexing` true and no
     * buckets. It ends with `indexing` false and, since it may have changed
     * thousands of buckets, none listed: query again for what it indexed.
     * A short pass is never announced and lists the buckets it changed.
     */
    indexing: indexingFlag,
  },
  /** A Plan Limit's latest value. On subscribe, the Daemon first sends every one it knows. */
  PlanLimitChanged: { limit: PlanLimit },
  /** Removes an exact window, or all scopes of a kind when an older sender omits scope. */
  PlanLimitRemoved: {
    provider: Schema.String,
    account: Schema.NullOr(Schema.String),
    kind: PlanLimitKind,
    scope: Schema.optionalKey(Schema.NullOr(Schema.String)),
  },
  /**
   * The newest named plan for one provider and account, which can outlive or precede any window
   * (ADR 0130). On subscribe, every known one comes before the Plan Limits. Sent only to Clients
   * that announce `usage.plan-evidence`.
   */
  PlanEvidenceChanged: { evidence: PlanEvidence },
});

export type UsageStreamItem = typeof UsageStreamItem.Type;

export type PlanLimitChange = Exclude<UsageStreamItem, { readonly _tag: "UsageChanged" }>;

export const applyPlanLimitChange = (limits: ReadonlyArray<PlanLimit>, change: PlanLimitChange) => {
  if (UsageStreamItem.guards.PlanLimitChanged(change)) {
    const key = planLimitKey(change.limit);

    return [...limits.filter((limit) => planLimitKey(limit) !== key), change.limit];
  }

  // A plan is not a window: `applyPlanEvidenceChange` keeps it.
  if (UsageStreamItem.guards.PlanEvidenceChanged(change)) return limits;

  return limits.filter(
    (limit) =>
      limit.provider !== change.provider ||
      limit.account !== change.account ||
      limit.kind !== change.kind ||
      (change.scope !== undefined && limit.scope !== change.scope)
  );
};

/** The newest named plan per provider and account; an older or repeated one changes nothing. */
export const applyPlanEvidenceChange = (
  plans: ReadonlyArray<PlanEvidence>,
  change: PlanLimitChange
): ReadonlyArray<PlanEvidence> => {
  if (!UsageStreamItem.guards.PlanEvidenceChanged(change)) return plans;
  const { evidence } = change;

  const known = plans.find(
    (plan) => plan.provider === evidence.provider && plan.account === evidence.account
  );

  if (known !== undefined && !newerPlan(evidence, known)) return plans;

  return [...plans.filter((plan) => plan !== known), evidence];
};

/** `a` + `b`, kind by kind. */
export const addTokens = (a: TokenCounts, b: TokenCounts): TokenCounts =>
  new TokenCounts({
    input: a.input + b.input,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
    output: a.output + b.output,
    reasoning: a.reasoning + b.reasoning,
    cacheWrite1h: a.cacheWrite1h + b.cacheWrite1h,
  });

/** No tokens at all: the start of a sum. */
export const noTokens = new TokenCounts({
  input: 0,
  cacheRead: 0,
  cacheWrite: 0,
  output: 0,
  reasoning: 0,
  cacheWrite1h: 0,
});

/**
 * The tokens in `buckets`: all of them, and the part that ran in Agent
 * Sessions (through Polaris). The rest is Harness work outside Polaris.
 */
export const usageShare = (
  buckets: ReadonlyArray<UsageBucket>
): { readonly all: TokenCounts; readonly polaris: TokenCounts } =>
  buckets.reduce(
    (share, bucket) => ({
      all: addTokens(share.all, bucket.tokens),
      polaris: bucket.sessionId === null ? share.polaris : addTokens(share.polaris, bucket.tokens),
    }),
    { all: noTokens, polaris: noTokens }
  );
