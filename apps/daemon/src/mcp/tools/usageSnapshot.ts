import {
  claudePlanWindows,
  namedPlanEvidence,
  newerPlan,
  scrubCredentials,
  type PlanEvidence,
  type PlanLimit,
} from "@polaris/protocol";
import { Effect, Option, Schema } from "effect";
import { accountKey } from "../../usage/sources/cache.ts";
import { UsageIndex, type QuotaSnapshot } from "../../usage/service.ts";
import { sessionTool, text } from "./session.ts";
import { READ_ONLY, TEXT_CAP, type BoundTool, type ConstellationCommands } from "./shared.ts";
import { inline } from "./traceFormat.ts";

const snapshots = new WeakMap<ConstellationCommands, Effect.Effect<QuotaSnapshot>>();

export const attachUsageSnapshot = (commands: ConstellationCommands) =>
  Effect.gen(function* () {
    const usage = yield* Effect.serviceOption(UsageIndex);

    if (Option.isSome(usage) && usage.value.cachedQuota !== undefined)
      snapshots.set(commands, usage.value.cachedQuota);
  });

const label = (value: string) => inline(scrubCredentials(value)).slice(0, 128);

const windowView = (limit: PlanLimit) => ({
  kind: label(limit.kind),
  scope: limit.scope === null ? null : label(limit.scope),
  windowMinutes: limit.windowMinutes,
  usedPercent: limit.usedPercent,
  status: limit.status,
  resetsAt: limit.resetsAt,
  fetchedAt: limit.observedAt,
});

type Identity = Pick<PlanLimit, "provider" | "account">;

type Window = ReturnType<typeof windowView>;

interface Group extends Identity {
  windows: Array<Window>;
  latestWindow: string | null;
  plan: PlanEvidence | undefined;
}

const groupSnapshot = ({ limits, plans }: QuotaSnapshot) => {
  const groups = new Map<string, Group>();
  const { absent } = claudePlanWindows(limits, plans);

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

    if (absent(limit)) continue;
    const entry = group(limit);
    const window = windowView(limit);
    entry.windows.push(window);

    if (
      entry.latestWindow === null ||
      Date.parse(window.fetchedAt) > Date.parse(entry.latestWindow)
    )
      entry.latestWindow = window.fetchedAt;
  }

  // Only the routing fields cross the MCP boundary, not the cache's objects.
  return [...groups.values()].map(({ provider, account, latestWindow, plan, windows }) => ({
    provider: label(provider),
    account: account === null ? null : label(account),
    plan: plan === undefined ? null : label(plan.plan),
    fetchedAt: latestWindow ?? plan?.observedAt ?? null,
    windows,
  }));
};

const windowLine = (window: Window) => {
  const scope = window.scope === null ? "" : ` / ${window.scope}`;
  const duration = window.windowMinutes === null ? "" : ` (${window.windowMinutes} min)`;

  const usage =
    window.usedPercent === null
      ? `usage unknown (${window.status})`
      : `${window.usedPercent}% used`;

  const reset = window.resetsAt ?? "unknown";

  return `  ${window.kind}${scope}${duration}: ${usage}; resetsAt ${reset}; fetchedAt ${window.fetchedAt}`;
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

export const usageSnapshotTools = (commands: ConstellationCommands): ReadonlyArray<BoundTool> => {
  const cache = snapshots.get(commands);

  if (cache === undefined) return [];

  return [
    sessionTool(
      "usage_snapshot",
      "Check this Host’s last cached Plan Limits for model routing: usage, resets and reading times by provider, account and window. For quota tie-breaks use weekly (10,080 min): Codex’s shared window for Sol, Astra and Daybreak; Claude’s overall window plus its Fable-only window for Fable; Antigravity’s Gemini weekly window for Gemini seats. Compare usage with the share of the window elapsed at fetchedAt. Claude Ultra has no five-hour window. May be empty or stale; never refreshes sources.",
      Schema.Record(Schema.String, Schema.Never),
      () => Effect.map(cache, snapshotResult),
      { annotations: READ_ONLY }
    ),
  ];
};
