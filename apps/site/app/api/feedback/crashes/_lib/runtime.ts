import { createHash, timingSafeEqual } from "node:crypto";
import { Schema } from "effect";
import { apiNotFound } from "../../../../../lib/api-error";
import type { Fetcher } from "../../../telemetry/v1/_lib/http";
import { createReleasedVersions } from "../../../telemetry/v1/_lib/releases";
import { upstashTelemetry } from "../../../telemetry/v1/_lib/store";
import { unavailable } from "../../v1/_lib/http";
import { createAxiomCrashSource, previousUtcDay, type CrashSourceConfig } from "./axiom";
import { linearCrashTracker } from "./linear";
import { syncDailyCrashes, type CrashSyncResult, type DailyIssueBudget } from "./sync";

type Env = Readonly<Record<string, string | undefined>>;

const sha256Digest = (value: string) => createHash("sha256").update(value).digest();

const BUDGET_KEY_PREFIX = "polaris:feedback:crashes:";

const BUDGET_TTL_SECONDS = 48 * 60 * 60;

const CONSUME_SLOT_LUA = [
  'local current = tonumber(redis.call("GET", KEYS[1]) or "0")',
  "if current >= tonumber(ARGV[1]) then return 0 end",
  'redis.call("INCR", KEYS[1])',
  'redis.call("EXPIRE", KEYS[1], tonumber(ARGV[2]))',
  "return 1",
].join("\n");

const decodeFlag = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ result: Schema.Literals([0, 1]) }))
);

/** Atomic per-UTC-day caps on opened and on reopened Crash Signature issues, stored in Upstash Redis. */
export function upstashIssueBudget(
  url: string,
  token: string,
  fetcher: Fetcher = fetch
): DailyIssueBudget {
  return {
    consume: async (write, day, limit) => {
      const response = await fetcher(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify([
          "EVAL",
          CONSUME_SLOT_LUA,
          1,
          `${BUDGET_KEY_PREFIX}${write}:${day}`,
          limit,
          BUDGET_TTL_SECONDS,
        ]),
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(2_000),
      });

      if (!response.ok) throw new Error("Crash issue budget store refused a command");

      return decodeFlag(await response.text()).result === 1;
    },
  };
}

/** Protects the crash cron with constant-time `Authorization: Bearer <CRON_SECRET>` verification. */
export function crashCronRoute(
  secret: string | undefined,
  run: () => Promise<CrashSyncResult | null>
) {
  const expected = secret ? sha256Digest(`Bearer ${secret}`) : null;

  return async (request: Request) => {
    if (expected === null) return apiNotFound();
    const actual = sha256Digest(request.headers.get("authorization") ?? "");

    if (!timingSafeEqual(actual, expected)) return apiNotFound();

    try {
      const result = await run();

      if (result === null) return unavailable();

      return Response.json(result, { status: 200, headers: { "cache-control": "no-store" } });
    } catch {
      return unavailable();
    }
  };
}

type AxiomConfigDraft = { -readonly [K in keyof CrashSourceConfig]: CrashSourceConfig[K] };

// Without the Reports dataset no installation can be shown established, so the cron stays off.
function axiomCrashConfig(env: Env, fetcher: Fetcher): CrashSourceConfig | null {
  const token = env.TELEMETRY_AXIOM_QUERY_TOKEN?.trim();
  const reportsDataset = env.TELEMETRY_AXIOM_DATASET?.trim();

  if (!token || !reportsDataset) return null;
  const dataset = env.TELEMETRY_AXIOM_CRASH_DATASET?.trim() || "telemetry-crashes";
  const domain = env.AXIOM_QUERY_DOMAIN?.trim();
  const orgId = env.AXIOM_ORG_ID?.trim();
  const config: AxiomConfigDraft = { token, dataset, reportsDataset, fetch: fetcher };

  if (domain) config.domain = domain;

  if (orgId) config.orgId = orgId;

  return config;
}

function redisConfig(env: Env) {
  const url = (env.KV_REST_API_URL ?? env.UPSTASH_REDIS_REST_URL)?.trim();
  const token = (env.KV_REST_API_TOKEN ?? env.UPSTASH_REDIS_REST_TOKEN)?.trim();

  if (!url?.startsWith("https://") || !token) return null;

  return { url, token };
}

function createRedisServices(env: Env, fetcher: Fetcher, now: () => number) {
  const redis = redisConfig(env);

  if (!redis) return null;

  const store = upstashTelemetry({
    url: redis.url,
    token: redis.token,
    sourceSecret: "",
    vercel: env.VERCEL === "1",
    now,
    fetcher,
  });

  const isReleased = createReleasedVersions(store.releaseHistory, {
    fetcher,
    token: env.GITHUB_TOKEN?.trim(),
    now,
  }).has;

  const issueBudget = upstashIssueBudget(redis.url, redis.token, fetcher);

  return { isReleased, issueBudget };
}

/** Builds the daily Vercel cron handler for Diagnostics crashes without Feedback (ENG-1674). */
export function createCrashCron(env: Env, fetcher: Fetcher = fetch, now = Date.now) {
  const axiom = axiomCrashConfig(env, fetcher);
  const redis = createRedisServices(env, fetcher, now);

  const hasLinear = Boolean(
    env.FEEDBACK_LINEAR_CLIENT_ID?.trim() && env.FEEDBACK_LINEAR_CLIENT_SECRET?.trim()
  );

  return crashCronRoute(env.CRON_SECRET?.trim(), async () => {
    if (!axiom || !redis || !hasLinear) return null;

    return syncDailyCrashes({
      day: previousUtcDay(now()),
      crashes: createAxiomCrashSource(axiom),
      isReleased: redis.isReleased,
      issueBudget: redis.issueBudget,
      tracker: linearCrashTracker(),
    });
  });
}
