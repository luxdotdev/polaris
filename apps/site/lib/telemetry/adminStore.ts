import { randomBytes } from "node:crypto";
import { Schema } from "effect";
import {
  memoryStore,
  readUpstashConfig,
  upstashStore,
  upstashTransaction,
  type LimitStore,
} from "../../app/api/email/_lib/limiter";

import type { Fetcher } from "../log";

export type AdminEnv = Readonly<Record<string, string | undefined>>;

export interface AdminStore {
  readonly limits: LimitStore;
  readonly generation: () => Promise<string | null>;
  readonly generationForSignIn: () => Promise<string>;
  readonly revoke: () => Promise<void>;
  /** Marks one lapsed session signed out, by its digest, for as long as its cookie could last. */
  readonly retire: (digest: string, ttlMs: number) => Promise<void>;
  readonly retired: (digest: string) => Promise<boolean>;
}

export const isProduction = (env: AdminEnv) => env.NODE_ENV === "production";

export const randomToken = () => randomBytes(32).toString("base64url");

const GENERATION_KEY = "polaris:telemetry:session-generation";

const retiredKey = (digest: string) => `polaris:telemetry:retired-session:${digest}`;

const Value = Schema.Struct({ result: Schema.NullOr(Schema.String) });

const SetReply = Schema.Struct({ result: Schema.NullOr(Schema.Literal("OK")) });

const decode = <S extends Schema.ConstraintDecoder<unknown>>(schema: S) =>
  Schema.decodeUnknownSync(Schema.fromJsonString(schema));

const readValue = decode(Schema.Tuple([Value]));

const initializeGeneration = decode(Schema.Tuple([SetReply, Value]));

const writeValue = decode(Schema.Tuple([Schema.Struct({ result: Schema.Literal("OK") })]));

function sharedAdminStore(url: string, token: string, fetcher: Fetcher): AdminStore {
  const transact = upstashTransaction(url, token, fetcher);

  return {
    limits: upstashStore(url, token, fetcher),
    generation: async () => readValue(await transact([["GET", GENERATION_KEY]]))[0].result,
    generationForSignIn: async () => {
      const [, { result }] = initializeGeneration(
        await transact([
          ["SET", GENERATION_KEY, randomToken(), "NX"],
          ["GET", GENERATION_KEY],
        ])
      );

      if (!result) throw new Error("Missing telemetry session generation");

      return result;
    },
    revoke: async () => {
      writeValue(await transact([["SET", GENERATION_KEY, randomToken()]]));
    },
    retire: async (digest, ttlMs) => {
      writeValue(await transact([["SET", retiredKey(digest), "1", "PX", ttlMs]]));
    },
    retired: async (digest) =>
      readValue(await transact([["GET", retiredKey(digest)]]))[0].result !== null,
  };
}

function makeDevState() {
  let generation = randomToken();
  const retired = new Set<string>();

  const store: AdminStore = {
    limits: memoryStore(),
    generation: async () => generation,
    generationForSignIn: async () => generation,
    revoke: async () => {
      generation = randomToken();
    },
    retire: async (digest) => {
      retired.add(digest);
    },
    retired: async (digest) => retired.has(digest),
  };

  return { store, secret: randomBytes(32) };
}

export function developmentAdminState() {
  // SAFETY: Only this module sets this property, across Next's Proxy, API and render bundles.
  const runtime = globalThis as typeof globalThis & {
    polarisTelemetryDev?: ReturnType<typeof makeDevState>;
  };

  return (runtime.polarisTelemetryDev ??= makeDevState());
}

export const storeConfigured = (env: AdminEnv) =>
  !isProduction(env) || readUpstashConfig(env) !== null;

export function adminStore(env: AdminEnv, fetcher: Fetcher = fetch): AdminStore | null {
  const config = readUpstashConfig(env);

  if (config !== null) return sharedAdminStore(config.url, config.token, fetcher);

  return isProduction(env) ? null : developmentAdminState().store;
}
