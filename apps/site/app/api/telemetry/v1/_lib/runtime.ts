import type { Fetcher } from "./http";
import { axiomIngest } from "./axiom";
import { releaseCrashSources } from "./crash-sources";
import { crashesRoute } from "./crashes";
import { unavailable } from "./http";
import { registerRoute } from "./identity";
import { profilesRoute } from "./profiles";
import { r2Presign } from "./r2";
import { releaseRefreshRoute } from "./release-refresh";
import { createReleasedVersions } from "./releases";
import { reportsRoute } from "./reports";
import { upstashTelemetry, type TelemetryLimits } from "./store";

const disabled = async (_request: Request) => unavailable();

type Env = Readonly<Record<string, string | undefined>>;

function getR2(env: Env) {
  const accountId = env.TELEMETRY_R2_ACCOUNT_ID?.trim() ?? "";
  const bucket = env.TELEMETRY_R2_BUCKET?.trim() ?? "";
  const accessKeyId = env.TELEMETRY_R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.TELEMETRY_R2_SECRET_ACCESS_KEY?.trim();

  if (!/^[a-f0-9]{32}$/.test(accountId) || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket))
    return null;

  if (!accessKeyId || !secretAccessKey) return null;

  return { accountId, bucket, accessKeyId, secretAccessKey };
}

function configuredLimit(value: string | undefined, max: number) {
  const text = value?.trim() ?? "";
  const limit = Number(text);

  return /^[1-9]\d{0,6}$/.test(text) && limit <= max ? limit : undefined;
}

function getStore(env: Env, fetcher: Fetcher, now: () => number, sourceSecret = "") {
  const url = (env.KV_REST_API_URL ?? env.UPSTASH_REDIS_REST_URL)?.trim();
  const token = (env.KV_REST_API_TOKEN ?? env.UPSTASH_REDIS_REST_TOKEN)?.trim();

  if (!url?.startsWith("https://") || !token || sourceSecret === token) return null;

  const profilesPerDay = configuredLimit(env.TELEMETRY_PROFILE_DAILY_LIMIT, 512);
  const registrations = configuredLimit(env.TELEMETRY_REGISTRATION_LIMIT, 1_000_000);
  const limits: TelemetryLimits = {};

  if (profilesPerDay !== undefined) limits.profilesPerDay = profilesPerDay;

  if (registrations !== undefined) limits.registrations = registrations;

  return upstashTelemetry({
    url,
    token,
    sourceSecret,
    vercel: env.VERCEL === "1",
    now,
    fetcher,
    limits,
  });
}

export function createTelemetryReleaseRefresh(env: Env, fetcher: Fetcher = fetch, now = Date.now) {
  const store = getStore(env, fetcher, now);

  const releases =
    store &&
    createReleasedVersions(store.releaseHistory, { fetcher, token: env.GITHUB_TOKEN?.trim(), now });

  return releaseRefreshRoute(env.CRON_SECRET?.trim(), releases?.refresh ?? (async () => false));
}

export function createTelemetryRoutes(env: Env, fetcher: Fetcher = fetch, now = Date.now) {
  const sourceSecret = env.TELEMETRY_RATE_LIMIT_SECRET?.trim();
  const store = sourceSecret && getStore(env, fetcher, now, sourceSecret);

  if (env.TELEMETRY_INGEST_ENABLED !== "1" || !store) {
    return { register: disabled, reports: disabled, profiles: disabled, crashes: disabled };
  }

  const { admit } = store;
  const axiomToken = env.TELEMETRY_AXIOM_INGEST_TOKEN?.trim();
  const region = env.TELEMETRY_AXIOM_REGION ?? "us-east-1";

  const seedIds = new Set(
    (env.TELEMETRY_SEED_INSTALLATION_IDS ?? "")
      .split(/[\s,]+/)
      .filter((id) => /^[a-f0-9]{32}$/.test(id))
  );

  const r2 = getR2(env);

  const axiom =
    axiomToken && (region === "us-east-1" || region === "eu-central-1")
      ? {
          admit,
          store,
          ingest: axiomIngest(axiomToken, region, fetcher),
          released: createReleasedVersions(store.releaseHistory, {
            fetcher,
            token: env.GITHUB_TOKEN?.trim(),
            now,
          }).has,
          now,
        }
      : null;

  return {
    register: registerRoute(admit, store, now),
    reports: axiom ? reportsRoute({ ...axiom, seedIds }) : disabled,
    crashes: axiom
      ? crashesRoute({ ...axiom, sources: releaseCrashSources(fetcher, now) })
      : disabled,
    profiles: r2 ? profilesRoute({ admit, store, presign: r2Presign(r2), now }) : disabled,
  };
}

export const telemetryRoutes = createTelemetryRoutes(process.env);
