import { start } from "workflow/api";
import { readUpstashConfig, upstashStore, type LimitEnv } from "../../../email/_lib/limiter";
import { feedbackBucket } from "../../_lib/store";
import { feedbackIntake } from "../../_lib/workflow";
import { routes } from "./ingest";
import { unavailable } from "./http";

export function liveRoutes(env: LimitEnv, dry = false) {
  const disabled = {
    challenge: async (_request: Request) => unavailable(),
    feedback: async (_request: Request) => unavailable(),
    diagnostics: async (_request: Request, _id: string) => unavailable(),
  };

  const redis = readUpstashConfig(env);
  const secret = env.FEEDBACK_RATE_LIMIT_SECRET?.trim();

  if (
    env.VERCEL !== "1" ||
    (!dry && env.FEEDBACK_INGEST_ENABLED !== "1") ||
    !redis ||
    !secret ||
    secret.length < 32 ||
    secret === redis.token ||
    secret === env.TELEMETRY_RATE_LIMIT_SECRET
  )
    return disabled;

  const limits = upstashStore(redis.url, redis.token);

  if (dry) return routes({ dry: true, limits, secret });

  try {
    return routes({
      bucket: feedbackBucket(env),
      limits,
      secret,
      start: async (id) => {
        await start(feedbackIntake, [id]);
      },
    });
  } catch {
    return disabled;
  }
}

export const live = liveRoutes(process.env);

export const dryRun = liveRoutes(process.env, true);
