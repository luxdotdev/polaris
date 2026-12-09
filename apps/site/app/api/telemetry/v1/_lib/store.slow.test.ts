import { RedisClient } from "bun";
import { expect, test } from "bun:test";
import { Schema } from "effect";
import { upstashTelemetry, type Reservation } from "./store";

const url = process.env.POLARIS_TEST_TELEMETRY_REDIS_URL ?? "";

const commandOf = Schema.decodeUnknownSync(
  Schema.Array(Schema.Union([Schema.String, Schema.Number]))
);

const integer = Schema.decodeUnknownSync(Schema.Int);

const json = Schema.decodeUnknownSync(Schema.Json);

test.skipIf(!url)(
  "racing Redis reservations can be refused and retried; commit preserves the expiry",
  async () => {
    if (!/^redis:\/\/127\.0\.0\.1:\d+\/?$/.test(url))
      throw new Error("Use an isolated loopback Redis");

    const redis = new RedisClient(url);
    const other = new RedisClient(url);
    const touched = new Set<string>();

    const adapter = (connection: RedisClient) =>
      upstashTelemetry({
        url: "https://redis.test",
        token: "test-token",
        vercel: false,
        fetcher: async (_url, { body }) => {
          const [command, ...args] = commandOf(await new Response(body).json()).map(String);

          if (command === undefined) throw new Error("Expected a Redis command");
          const key = command === "EVAL" ? args[2] : args[0];

          if (key !== undefined) touched.add(key);

          return Response.json({ result: json(await connection.send(command, args)) });
        },
      });

    const first = adapter(redis);
    const second = adapter(other);

    const reservation: Reservation = {
      dataset: "telemetry-reports",
      reportId: crypto.randomUUID(),
      digest: "original",
      ttlSeconds: 60,
    };

    const conflicting = { ...reservation, digest: "conflict" };

    try {
      expect(
        (await Promise.all([first.reserve(reservation), second.reserve(reservation)])).sort()
      ).toEqual(["new", "pending"]);
      expect(await second.replay(reservation)).toBe("pending");
      expect(await second.reserve(conflicting)).toBe("conflict");
      expect(
        await second.finish(conflicting, false).then(
          () => false,
          () => true
        )
      ).toBe(true);
      expect(await first.replay(reservation)).toBe("pending");

      await first.finish(reservation, false);
      expect(await second.replay(reservation)).toBeNull();
      expect(await second.reserve(reservation)).toBe("new");
      const [key] = touched;

      if (key === undefined) throw new Error("Expected a Redis key");
      expect(touched.size).toBe(1);
      const expiry = integer(await redis.send("PEXPIRETIME", [key]));

      expect(expiry).toBeGreaterThan(Date.now());
      await second.finish(reservation, true);
      expect(integer(await redis.send("PEXPIRETIME", [key]))).toBe(expiry);
      expect(await first.reserve(reservation)).toBe("committed");
      expect(await first.replay(reservation)).toBe("committed");
      expect(
        await second.finish(reservation, false).then(
          () => false,
          () => true
        )
      ).toBe(true);
      expect(await first.reserve(conflicting)).toBe("conflict");
    } finally {
      if (touched.size > 0) await redis.send("DEL", [...touched]);
      redis.close();
      other.close();
    }
  }
);
