import { start } from "workflow/api";
import { readUpstashConfig, upstashStore, type LimitEnv } from "../../../email/_lib/limiter";
import { feedbackBucket } from "../../_lib/store";
import { feedbackIntake } from "../../_lib/workflow";
import { routes } from "./ingest";
import { unavailable } from "./http";

export function liveRoutes(env: LimitEnv) {
  const disabled = {
    feedback: async (_request: Request) => unavailable(),
    diagnostics: async (_request: Request, _id: string) => unavailable(),
  };

  const redis = readUpstashConfig(env);
  const secret = env.FEEDBACK_RATE_LIMIT_SECRET?.trim();

  if (
    env.VERCEL !== "1" ||
    env.FEEDBACK_INGEST_ENABLED !== "1" ||
    !redis ||
    !secret ||
    secret.length < 32 ||
    secret === redis.token ||
    secret === env.TELEMETRY_RATE_LIMIT_SECRET
  )
    return disabled;

  try {
    return routes({
      bucket: feedbackBucket(env),
      limits: upstashStore(redis.url, redis.token),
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
