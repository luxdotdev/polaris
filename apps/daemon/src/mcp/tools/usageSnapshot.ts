import {
  claudePlanWindows,
  namedPlanEvidence,
  newerPlan,
  type PlanEvidence,
  type PlanLimit,
} from "@polaris/protocol";
import { Effect, Option, Schema } from "effect";
import { accountKey } from "../../usage/sources/cache.ts";
import { canonicalPlanName } from "../../usage/sources/labels.ts";
import { isUnmeasuredPrimary } from "../../usage/sources/windows.ts";
import { UsageIndex, type QuotaSnapshot } from "../../usage/service.ts";
import { text } from "./session.ts";
import {
  errorResult,
  jsonSchema,
  READ_ONLY,
  rejection,
  TEXT_CAP,
  type BoundTool,
  type ConstellationCommands,
} from "./shared.ts";
import {
  knownProvider,
  publicAccount,
  publicPlan,
  publicWindow,
  snapshotTimestamp,
} from "./usageSnapshotFields.ts";

const snapshots = new WeakMap<ConstellationCommands, Effect.Effect<QuotaSnapshot>>();

export const attachUsageSnapshot = (commands: ConstellationCommands) =>
  Effect.gen(function* () {
    const usage = yield* Effect.serviceOption(UsageIndex);

    if (Option.isSome(usage) && usage.value.cachedQuota !== undefined)
      snapshots.set(commands, usage.value.cachedQuota);
  });

type Identity = Pick<PlanLimit, "provider" | "account">;

type Window = ReturnType<typeof publicWindow>;

interface Group extends Identity {
  windows: Array<Window>;
  latestWindow: string | null;
  plan: PlanEvidence | undefined;
}

const canonicalReading = <A extends Pick<PlanLimit, "provider" | "plan">>(reading: A) => {
  if (reading.plan === null) return reading;
  const plan = canonicalPlanName(reading.provider, reading.plan);

  return plan === reading.plan ? reading : { ...reading, plan };
};

// A cache created by an older Daemon can still have the pre-canonical spelling.
const canonicalSnapshot = ({ limits, plans }: QuotaSnapshot): QuotaSnapshot => ({
  limits: limits.map(canonicalReading),
  plans: plans.map(canonicalReading),
});

const newestTimestamp = (previous: string | null, next: string | null) =>
  next !== null && (previous === null || next > previous) ? next : previous;

const groupSnapshot = (snapshot: QuotaSnapshot) => {
  const groups = new Map<string, Group>();
  const { limits, plans } = canonicalSnapshot(snapshot);
  const { absent, ultraSince } = claudePlanWindows(limits, plans);

  const hidden = (limit: PlanLimit) =>
    absent(limit) ||
    (limit.provider === "claude" &&
      limit.source === "codexbar" &&
      isUnmeasuredPrimary(limit) &&
      ultraSince(limit.account) !== null);

  const group = ({ provider, account }: Identity) => {
    const key = accountKey({ provider, account });
    const existing = groups.get(key);

    if (existing !== undefined) return existing;
    const next: Group = { provider, account, windows: [], latestWindow: null, plan: undefined };
    groups.set(key, next);

    return next;
  };

  const recordPlan = (plan: PlanEvidence) => {
    const entry = group(plan);

    if (entry.plan === undefined || newerPlan(plan, entry.plan)) entry.plan = plan;
  };

  for (const plan of plans) recordPlan(plan);

  for (const limit of limits) {
    const plan = namedPlanEvidence(limit);

    if (plan !== undefined) recordPlan(plan);

    if (hidden(limit)) continue;
    const entry = group(limit);
    const window = publicWindow(limit);
    entry.windows.push(window);

    entry.latestWindow = newestTimestamp(entry.latestWindow, window.fetchedAt);
  }

  return [...groups.values()].flatMap(({ provider, account, latestWindow, plan, windows }) =>
    knownProvider(provider)
      ? [
          {
            provider,
            account: publicAccount(account),
            plan: publicPlan(plan?.plan),
            fetchedAt:
              windows.length === 0 ? snapshotTimestamp(plan?.observedAt ?? null) : latestWindow,
            windows,
          },
        ]
      : []
  );
};

const windowLine = (window: Window) => {
  const scope = window.scope === null ? "" : ` / ${window.scope}`;
  const duration = window.windowMinutes === null ? "" : ` (${window.windowMinutes} min)`;

  const usage =
    window.usedPercent === null
      ? `usage unknown (${window.status ?? "no status"})`
      : `${window.usedPercent}% used`;

  const reset = window.resetsAt ?? "unknown";

  return `  ${window.kind}${scope}${duration}: ${usage}; resetsAt ${reset}; fetchedAt ${window.fetchedAt ?? "unknown"}`;
};

const cap = (lines: ReadonlyArray<string>) => {
  const body = lines.join("\n");

  if (body.length <= TEXT_CAP) return body;
  const notice = "\n… More readings are in structuredContent.accounts.";

  return body.slice(0, body.lastIndexOf("\n", TEXT_CAP - notice.length)) + notice;
};

const snapshotResult = (snapshot: QuotaSnapshot) => {
  const accounts = groupSnapshot(snapshot);

  const intro = accounts.some(({ windows }) => windows.length > 0)
    ? "Latest cached Plan Limits on this Host."
    : "No cached Plan Limit snapshot on this Host yet. No sources were run.";

  const lines = accounts.flatMap(({ provider, account, plan, fetchedAt, windows }) => [
    `${provider} · ${account ?? "account not reported"} · plan ${plan ?? "unknown"} · fetchedAt ${fetchedAt ?? "unknown"}`,
    ...windows.map(windowLine),
  ]);

  return { ...text([cap([intro, ...lines])]), structuredContent: { accounts } };
};

const NoFields = Schema.Record(Schema.String, Schema.Never);

const readNoFields = Schema.is(NoFields);

const inputSchema = jsonSchema(NoFields);

const invalidInput = () =>
  errorResult(
    rejection(
      "E-INPUT",
      "usage_snapshot takes no input fields.",
      "Remove all fields and call usage_snapshot with {}."
    )
  );

export const usageSnapshotTools = (commands: ConstellationCommands): ReadonlyArray<BoundTool> => {
  const cache = snapshots.get(commands);

  if (cache === undefined) return [];

  return [
    {
      name: "usage_snapshot",
      description:
        "Check this Host’s last cached Plan Limits for model routing: usage, resets and reading times by provider, account and window. For quota tie-breaks use weekly (10,080 min): Codex’s shared window for Sol, Astra and Daybreak; Claude’s overall window plus its Fable-only window for Fable; Antigravity’s Gemini weekly window for Gemini seats. Compare usage with the share of the window elapsed at fetchedAt. Claude Ultra has no five-hour window. May be empty or stale; never refreshes sources.",
      inputSchema,
      annotations: READ_ONLY,
      call: (input, signal) =>
        readNoFields(input)
          ? Effect.runPromise(
              Effect.map(cache, snapshotResult),
              signal === undefined ? undefined : { signal }
            )
          : Promise.resolve(invalidInput()),
    },
  ];
};
