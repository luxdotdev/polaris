import { RedisClient } from "bun";
import { InstallationId } from "@polaris/telemetry";
import { Schema } from "effect";
import type { Fetcher } from "./http";
import { upstashTelemetry } from "./store";
import { registration } from "./test-fixtures";

const commandOf = Schema.decodeUnknownSync(
  Schema.Array(Schema.Union([Schema.String, Schema.Number]))
);

const integer = Schema.decodeUnknownSync(Schema.Int);

const scanResult = Schema.decodeUnknownSync(
  Schema.Tuple([Schema.String, Schema.Array(Schema.String)])
);

const json = Schema.decodeUnknownSync(Schema.Json);

export const prefix = "polaris:product-telemetry:v1";

export const sourceSecret = "test-source-secret";

export const id = (n: number) => InstallationId.make(n.toString(16).padStart(32, "0"));

export const pinKey = (n: InstallationId) => `${prefix}:registration:v2:pin:${n}`;

export const index = `${prefix}:registration:v2:expiry`;

export const headers = (ip = "203.0.113.177") => new Headers({ "x-vercel-forwarded-for": ip });

/** Each test file passes its own `database`: files run in parallel and share the server and key names. */
export function redisFixture(url: string, database: number) {
  if (!/^redis:\/\/127\.0\.0\.1:\d+\/?$/.test(url))
    throw new Error("Use an isolated loopback Redis");
  const databaseUrl = new URL(`/${database}`, url).href;
  const redis = new RedisClient(databaseUrl);
  const other = new RedisClient(databaseUrl);
  const touched = new Set<string>();

  const redisFetch =
    (connection: RedisClient = redis): Fetcher =>
    async (_url, { body }) => {
      const [command, ...args] = commandOf(await new Response(body).json()).map(String);

      if (command === undefined) throw new Error("Expected a Redis command");
      const keys = command === "EVAL" ? args.slice(2, 2 + Number(args[1])) : args.slice(0, 1);

      for (const key of keys) touched.add(key);

      return Response.json({ result: json(await connection.send(command, args)) });
    };

  const adapter = (
    options: Partial<Parameters<typeof upstashTelemetry>[0]> = {},
    connection = redis
  ) =>
    upstashTelemetry({
      url: "https://redis.test",
      token: "test-token",
      sourceSecret,
      vercel: true,
      fetcher: redisFetch(connection),
      ...options,
    });

  return {
    adapter,
    redisFetch,
    redis,
    other,
    touched,
    expiry: async (key: string) => integer(await redis.send("PEXPIRETIME", [key])),
    close: async () => {
      try {
        let cursor = "0";

        do {
          const [next, keys] = scanResult(
            await redis.send("SCAN", [cursor, "MATCH", `${prefix}:registration:v2:confirmed:*`])
          );

          for (const key of keys) touched.add(key);
          cursor = next;
        } while (cursor !== "0");

        if (touched.size > 0) await redis.send("DEL", [...touched]);
      } finally {
        redis.close();
        other.close();
      }
    },
  };
}

export const register = (
  store: ReturnType<typeof upstashTelemetry>,
  n = registration.installationId,
  ip?: string
) => store.register(n, registration.publicKeys, headers(ip), registration.pow.difficultyBits);
