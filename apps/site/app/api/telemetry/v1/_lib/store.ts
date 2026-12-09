import type { Fetcher } from "./http";
import { createHash, createHmac } from "node:crypto";
import {
  type InstallationPublicKeys,
  RegistrationDifficulty,
  type InstallationId,
} from "@polaris/telemetry/identity";
import { Schema } from "effect";
import { sourceIdentity } from "../../../email/_lib/limiter";
import type { Admission } from "./http";
import {
  ADMIT,
  CLAIM_PROFILE,
  FINISH,
  REGISTER,
  RESERVE,
  registrationWindowDays,
} from "./store-scripts";

export type Dataset = "telemetry-reports" | "telemetry-crashes";

export interface Reservation {
  readonly dataset: Dataset;
  readonly reportId: string;
  readonly digest: string;
  readonly ttlSeconds: number;
  readonly installationId: InstallationId;
  readonly registeredAt: number;
  readonly receivedAt: number;
  readonly renewRegistration?: boolean;
}

interface ProfileClaim {
  readonly installationId: InstallationId;
  readonly registeredAt: number;
  readonly receivedAt: number;
  readonly expiresAt: number;
  readonly digest: string;
}

const RegisterResult = Schema.Union([
  Schema.Literals(["new", "existing", "limited"]),
  RegistrationDifficulty,
]);

const ReserveResult = Schema.Literals([
  "new",
  "pending",
  "committed",
  "conflict",
  "limited",
  "daily_limit",
  "not_registered",
]);

const ProfileResult = Schema.Literals(["allowed", "conflict", "limited", "not_registered"]);

export interface TelemetryStore {
  getRegistration(id: InstallationId): Promise<Registration | null>;
  register(
    id: InstallationId,
    keys: InstallationPublicKeys,
    headers: Headers,
    provedBits: number
  ): Promise<typeof RegisterResult.Type>;
  replay(reservation: Reservation): Promise<"pending" | "committed" | null>;
  reserve(reservation: Reservation): Promise<typeof ReserveResult.Type>;
  finish(reservation: Reservation, confirmed: boolean): Promise<void>;
  claimProfileDay(claim: ProfileClaim): Promise<typeof ProfileResult.Type>;
}

export interface ReleaseHistory {
  has(version: string): Promise<boolean>;
  startRefresh(): Promise<boolean>;
  remember(versions: ReadonlyArray<string>): Promise<void>;
  finishRefresh(): Promise<void>;
  isFresh(): Promise<boolean>;
}

const Pin = Schema.Tuple([
  Schema.Int,
  Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/)),
  Schema.Array(Schema.Int),
]);

type Registration = {
  readonly keyDigest: string;
  readonly registeredAt: number;
  readonly registrationDay: string;
};

export const pinDigest = (keys: InstallationPublicKeys) =>
  createHash("sha256").update(keys.ed25519).update(":").update(keys.mlDsa44).digest("base64url");

const decodePin = Schema.decodeUnknownSync(Schema.fromJsonString(Pin), {
  onExcessProperty: "error",
});

const keyPrefix = "polaris:product-telemetry:v1";

const publishedVersionsKey = `${keyPrefix}:release-history:versions`;

const releaseRefreshKey = `${keyPrefix}:release-history:refresh`;

const releaseRefreshSeconds = 300;

const registrationPrefix = `${keyPrefix}:registration:v2`;

const pinPrefix = `${registrationPrefix}:pin:`;

const identityKey = (id: InstallationId) => `${pinPrefix}${id}`;

const pinIndex = `${registrationPrefix}:expiry`;

const unprovenIndex = `${registrationPrefix}:unproven`;

const confirmedIndex = `${registrationPrefix}:confirmed`;

const reportKey = (r: Reservation) => `${keyPrefix}:${r.dataset}:${r.reportId}`;

const minute = (time: number) => Math.floor(time / 60_000);

const day = (time: number) => new Date(time).toISOString().slice(0, 10);

const hourMs = 3_600_000;

const dayMs = 24 * hourMs;

export const profileMinRegistrationAgeMs = 7 * dayMs;

const pinLifetimeMs = registrationWindowDays * dayMs;

function reservationBudgets(r: Reservation) {
  const global = `${keyPrefix}:budget:${r.dataset}:${minute(r.receivedAt)}`;

  return r.dataset === "telemetry-crashes"
    ? [global, `${keyPrefix}:crash-day:${day(r.receivedAt)}:${r.installationId}`]
    : [global];
}

const resultOf = <A>(schema: Schema.Codec<A, unknown>) =>
  Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({ result: schema })));

const setResult = resultOf(Schema.NullOr(Schema.Literal("OK")));

const getResult = resultOf(Schema.NullOr(Schema.String));

const registerResult = resultOf(RegisterResult);

const profileResult = resultOf(ProfileResult);

const stateResult = resultOf(ReserveResult);

const integerResult = resultOf(Schema.Int);

const flagResult = resultOf(Schema.Literals([0, 1]));

const sourceLimits = { register: 60, reports: 240, profiles: 15, crashes: 60 } as const;

const productionLimits = {
  registrations: 250_000,
  registrationsPerNetworkDay: 120,
  registrationsFloodCeilingPerDay: 12_000,
  profilesPerDay: 128,
  reportsPerMinute: 6_000,
  crashesPerMinute: 600,
  crashStacksPerInstallationDay: 5,
};

export type TelemetryLimits = Partial<typeof productionLimits>;

type StoreConfig = {
  url: string;
  token: string;
  sourceSecret: string;
  vercel: boolean;
  now?: () => number;
  fetcher?: Fetcher;
  limits?: TelemetryLimits;
};

export function upstashTelemetry({
  url,
  token,
  sourceSecret,
  vercel,
  now = Date.now,
  fetcher = fetch,
  limits,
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

  const budgets = { ...productionLimits, ...limits };

  const sourceKey = (prefix: string, ip: string | undefined) =>
    ip === undefined
      ? "unknown"
      : createHmac("sha256", sourceSecret).update(`${prefix}:${ip}`).digest("hex");

  const evalScript = (
    script: string,
    keys: ReadonlyArray<string>,
    ...args: Array<string | number>
  ) => run(["EVAL", script, keys.length, ...keys, ...args]);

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
      const [registeredAt, keyDigest] = decodePin(result);

      return { keyDigest, registeredAt, registrationDay: day(registeredAt) };
    },
    register: async (id, publicKeys, headers, provedBits) => {
      const time = now();
      const prefix = `${keyPrefix}:registration:day:${day(time)}`;
      const previous = `${keyPrefix}:registration:day:${day(time - dayMs)}`;
      const network = sourceIdentity(headers, vercel)?.network;
      const todayKey = `${prefix}:network:${sourceKey(prefix, network)}`;
      const yesterdayKey = `${previous}:network:${sourceKey(previous, network)}`;

      const keys = [
        identityKey(id),
        pinIndex,
        todayKey,
        `${prefix}:total`,
        `${todayKey}:hourly`,
        `${yesterdayKey}:hourly`,
        unprovenIndex,
        confirmedIndex,
      ];

      return registerResult(
        await evalScript(
          REGISTER,
          keys,
          time + pinLifetimeMs,
          JSON.stringify([time, pinDigest(publicKeys), []]),
          budgets.registrationsPerNetworkDay,
          budgets.registrationsFloodCeilingPerDay,
          budgets.registrations,
          provedBits,
          Math.floor(time / hourMs) % 24,
          (Math.floor(time / dayMs) + 2) * dayMs,
          Math.floor(time / dayMs),
          id,
          pinPrefix
        )
      ).result;
    },
    replay: async (r) => {
      const { result } = getResult(await run(["GET", reportKey(r)]));

      if (result === `c:${r.digest}`) return "committed";

      if (result === `p:${r.digest}`) return "pending";

      return null;
    },
    reserve: async (r) =>
      stateResult(
        await evalScript(
          RESERVE,
          [reportKey(r), identityKey(r.installationId), ...reservationBudgets(r)],
          r.digest,
          r.ttlSeconds,
          r.registeredAt,
          r.dataset === "telemetry-crashes" ? budgets.crashesPerMinute : budgets.reportsPerMinute,
          budgets.crashStacksPerInstallationDay
        )
      ).result,
    finish: async (r, confirmed) => {
      const { result } = flagResult(
        await evalScript(
          FINISH,
          [
            reportKey(r),
            identityKey(r.installationId),
            pinIndex,
            unprovenIndex,
            confirmedIndex,
            ...reservationBudgets(r),
          ],
          r.digest,
          Number(confirmed),
          r.registeredAt,
          r.renewRegistration ? now() + pinLifetimeMs : "",
          r.installationId,
          Math.floor(r.receivedAt / dayMs)
        )
      );

      if (result !== 1) throw new Error("Product Telemetry reservation is no longer held");
    },
    claimProfileDay: async ({ installationId, registeredAt, receivedAt, expiresAt, digest }) => {
      const date = day(receivedAt);

      const keys = [
        `${keyPrefix}:profile-day:${date}:${installationId}`,
        identityKey(installationId),
        pinIndex,
        `${keyPrefix}:budget:profiles:${date}`,
      ];

      return profileResult(
        await evalScript(
          CLAIM_PROFILE,
          keys,
          digest,
          registeredAt,
          expiresAt,
          budgets.profilesPerDay,
          installationId
        )
      ).result;
    },
    admit: async (headers, route) => {
      const prefix = `${keyPrefix}:limit:${minute(now())}:${route}`;
      const source = sourceIdentity(headers, vercel);

      const keys = [
        `${prefix}:network:${sourceKey(prefix, source?.network)}`,
        `${prefix}:host:${sourceKey(prefix, source?.host)}`,
      ];

      return (
        flagResult(await evalScript(ADMIT, keys, sourceLimits[route] * 4, sourceLimits[route]))
          .result === 1
      );
    },
  };
}
