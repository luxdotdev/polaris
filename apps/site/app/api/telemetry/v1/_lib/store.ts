import type { Fetcher } from "./http";
import { createHmac } from "node:crypto";
import { InstallationPublicKeys, type InstallationId } from "@polaris/telemetry/identity";
import { Schema } from "effect";
import { sourceIdentity } from "../../../email/_lib/limiter";
import type { Admission } from "./http";

export type Dataset = "telemetry-reports" | "telemetry-crashes";

export interface Reservation {
  readonly dataset: Dataset;
  readonly reportId: string;
  readonly digest: string;
  readonly ttlSeconds: number;
}

export interface TelemetryStore {
  getRegistration(id: InstallationId): Promise<Registration | null>;
  register(id: InstallationId, keys: InstallationPublicKeys): Promise<boolean>;
  replay(reservation: Reservation): Promise<"pending" | "committed" | null>;
  reserve(reservation: Reservation): Promise<"new" | "pending" | "committed" | "conflict">;
  finish(reservation: Reservation, confirmed: boolean): Promise<void>;
  claimProfileDay(id: InstallationId, day: string, digest: string): Promise<boolean>;
}

export interface ReleaseHistory {
  has(version: string): Promise<boolean>;
  startRefresh(): Promise<boolean>;
  remember(versions: ReadonlyArray<string>): Promise<void>;
  finishRefresh(): Promise<void>;
  isFresh(): Promise<boolean>;
}

const DatedRegistration = Schema.Struct({
  publicKeys: InstallationPublicKeys,
  registrationDay: Schema.String,
});

type Registration = {
  readonly publicKeys: InstallationPublicKeys;
  readonly registrationDay: string | null;
};

const decodeRegistration = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Union([DatedRegistration, InstallationPublicKeys])),
  { onExcessProperty: "error" }
);

const Result = Schema.Literals(["new", "pending", "committed", "conflict"]);

const keyPrefix = "polaris:product-telemetry:v1";

const publishedVersionsKey = `${keyPrefix}:release-history:versions`;

const releaseRefreshKey = `${keyPrefix}:release-history:refresh`;

const releaseRefreshSeconds = 300;

const identityKey = (id: InstallationId) => `${keyPrefix}:identity:${id}`;

const reportKey = (r: Reservation) => `${keyPrefix}:${r.dataset}:${r.reportId}`;

const RESERVE = `
local prior = redis.call('GET', KEYS[1])
if prior == 'p:' .. ARGV[1] then return 'pending' end
if prior == 'c:' .. ARGV[1] then return 'committed' end
if prior then return 'conflict' end
redis.call('SET', KEYS[1], 'p:' .. ARGV[1], 'EX', ARGV[2])
return 'new'
`;

const FINISH = `
if redis.call('GET', KEYS[1]) ~= 'p:' .. ARGV[1] then return 0 end
if ARGV[2] == '1' then
  redis.call('SET', KEYS[1], 'c:' .. ARGV[1], 'KEEPTTL')
else
  redis.call('DEL', KEYS[1])
end
return 1
`;

const ADMIT = `
local total = redis.call('INCR', KEYS[1])
if total == 1 then redis.call('EXPIRE', KEYS[1], 60) end
if total > tonumber(ARGV[1]) then return 0 end
local source = redis.call('INCR', KEYS[2])
if source == 1 then redis.call('EXPIRE', KEYS[2], 60) end
if source > tonumber(ARGV[2]) then return 0 end
return 1
`;

const resultOf = <A>(schema: Schema.Codec<A, unknown>) =>
  Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({ result: schema })));

const setResult = resultOf(Schema.NullOr(Schema.Literal("OK")));

const getResult = resultOf(Schema.NullOr(Schema.String));

const stateResult = resultOf(Result);

const integerResult = resultOf(Schema.Int);

const flagResult = resultOf(Schema.Literals([0, 1]));

const sourceLimits = { register: 60, reports: 240, profiles: 15, crashes: 60 } as const;

type StoreConfig = {
  url: string;
  token: string;
  vercel: boolean;
  now?: () => number;
  fetcher?: Fetcher;
};

export function upstashTelemetry({
  url,
  token,
  vercel,
  now = Date.now,
  fetcher = fetch,
}: StoreConfig): TelemetryStore & { admit: Admission; releaseHistory: ReleaseHistory } {
  const run = async (command: ReadonlyArray<string | number>) => {
    const response = await fetcher(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(command),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(2_000),
    });

    if (!response.ok) throw new Error("Product Telemetry store refused a command");

    return response.text();
  };

  return {
    releaseHistory: {
      has: async (version) =>
        flagResult(await run(["SISMEMBER", publishedVersionsKey, version])).result === 1,
      startRefresh: async () =>
        setResult(
          await run(["SET", releaseRefreshKey, "refreshing", "NX", "EX", releaseRefreshSeconds])
        ).result === "OK",
      remember: async (versions) => {
        if (versions.length > 0)
          integerResult(await run(["SADD", publishedVersionsKey, ...versions]));
      },
      finishRefresh: async () => {
        setResult(await run(["SET", releaseRefreshKey, "fresh", "EX", releaseRefreshSeconds]));
      },
      isFresh: async () => getResult(await run(["GET", releaseRefreshKey])).result === "fresh",
    },
    getRegistration: async (id) => {
      const { result } = getResult(await run(["GET", identityKey(id)]));

      if (result === null) return null;
      const pin = decodeRegistration(result);

      // Existing key-only pins still authenticate but don't prove an installation's age.
      return "publicKeys" in pin ? pin : { publicKeys: pin, registrationDay: null };
    },
    register: async (id, publicKeys) => {
      const pin = { publicKeys, registrationDay: new Date(now()).toISOString().slice(0, 10) };
      const { result } = setResult(await run(["SET", identityKey(id), JSON.stringify(pin), "NX"]));

      return result === "OK";
    },
    replay: async (r) => {
      const { result } = getResult(await run(["GET", reportKey(r)]));

      if (result === `c:${r.digest}`) return "committed";

      if (result === `p:${r.digest}`) return "pending";

      return null;
    },
    reserve: async (r) =>
      stateResult(await run(["EVAL", RESERVE, 1, reportKey(r), r.digest, r.ttlSeconds])).result,
    finish: async (r, confirmed) => {
      const { result } = flagResult(
        await run(["EVAL", FINISH, 1, reportKey(r), r.digest, Number(confirmed)])
      );

      if (result !== 1) throw new Error("Product Telemetry reservation is no longer held");
    },
    claimProfileDay: async (id, day, digest) => {
      const key = `${keyPrefix}:profile-day:${day}:${id}`;
      const { result } = setResult(await run(["SET", key, digest, "NX", "EX", 86_400]));

      return result === "OK" || getResult(await run(["GET", key])).result === digest;
    },
    admit: async (headers, route) => {
      const window = Math.floor(now() / 60_000);
      const prefix = `${keyPrefix}:limit:${window}`;
      const ip = sourceIdentity(headers, vercel)?.host;

      const source =
        ip === undefined
          ? "unknown"
          : createHmac("sha256", token).update(`${prefix}:${route}:${ip}`).digest("hex");

      const command = [
        "EVAL",
        ADMIT,
        2,
        `${prefix}:total`,
        `${prefix}:${route}:${source}`,
        6_000,
        sourceLimits[route],
      ];

      return flagResult(await run(command)).result === 1;
    },
  };
}
