import { RedisClient } from "bun";
import { createHmac } from "node:crypto";
import { expect, test } from "bun:test";
import {
  InstallationId,
  ProfileId,
  type CrashReport,
  crashSigningBytes,
  profileSigningBytes,
  sign,
} from "@polaris/telemetry";
import { postRegistration } from "@polaris/telemetry/send";
import { Schema } from "effect";
import { sourceIdentity } from "../../../email/_lib/limiter";
import { crashesRoute } from "./crashes";
import { reportsRoute } from "./reports";
import { createTelemetryRoutes } from "./runtime";
import type { Fetcher } from "./http";
import { registerRoute } from "./identity";
import { upstashTelemetry, type Reservation } from "./store";
import { fakeAxiom, identity, registration, request, signReport } from "./test-fixtures";

const url = process.env.POLARIS_TEST_TELEMETRY_REDIS_URL ?? "";

const redisTest = test.skipIf(!url);

const commandOf = Schema.decodeUnknownSync(
  Schema.Array(Schema.Union([Schema.String, Schema.Number]))
);

const integer = Schema.decodeUnknownSync(Schema.Int);

const json = Schema.decodeUnknownSync(Schema.Json);

const prefix = "polaris:product-telemetry:v1";

const dayMs = 86_400_000;

const hourMs = 3_600_000;

const today = Math.floor(Date.now() / dayMs) * dayMs;

const receivedAt = today + 12 * hourMs;

const hour = (time: number) =>
  new Date(Math.floor(time / hourMs) * hourMs).toISOString().replace(".000Z", "Z");

const signedToday = () => signReport({ hour: hour(receivedAt - 2 * hourMs) });

const id = (n: number) => InstallationId.make(n.toString(16).padStart(32, "0"));

const pinKey = (n: InstallationId) => `${prefix}:registration:pin:${n}`;

const index = `${prefix}:registration:expiry`;

const refusal = (operation: Promise<void>) =>
  operation.then(
    () => false,
    (error) => error instanceof Error && error.message.includes("reservation is no longer held")
  );

const headers = (ip = "203.0.113.177") => new Headers({ "x-vercel-forwarded-for": ip });

function redisFixture() {
  if (!/^redis:\/\/127\.0\.0\.1:\d+\/?$/.test(url))
    throw new Error("Use an isolated loopback Redis");
  const redis = new RedisClient(url);
  const other = new RedisClient(url);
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
        if (touched.size > 0) await redis.send("DEL", [...touched]);
      } finally {
        redis.close();
        other.close();
      }
    },
  };
}

const register = (
  store: ReturnType<typeof upstashTelemetry>,
  n = registration.installationId,
  ip?: string
) => store.register(n, registration.publicKeys, headers(ip), registration.pow.difficultyBits);

redisTest(
  "racing Redis reservations can be refused and retried; pin renewal and replay expiry are independent",
  async () => {
    const f = redisFixture();
    let time = Date.now();
    const options = { now: () => time, limits: { reportsPerMinute: 1 } };
    const first = f.adapter(options);
    const second = f.adapter(options, f.other);

    try {
      expect(await register(first)).toBe("new");
      const key = pinKey(registration.installationId);
      const pinExpiry = await f.expiry(key);

      const reservation: Reservation = {
        dataset: "telemetry-reports",
        installationId: registration.installationId,
        registeredAt: time,
        receivedAt: time,
        renewRegistration: true,
        reportId: crypto.randomUUID(),
        digest: "original",
        ttlSeconds: 60,
      };

      const conflicting = { ...reservation, digest: "conflict" };
      const fresh = { ...reservation, reportId: crypto.randomUUID() };

      expect(
        (await Promise.all([first.reserve(reservation), second.reserve(reservation)])).sort()
      ).toEqual(["new", "pending"]);
      expect(await second.replay(reservation)).toBe("pending");
      expect(await second.reserve(conflicting)).toBe("conflict");
      expect(await second.reserve(fresh)).toBe("limited");
      expect(await refusal(second.finish(conflicting, false))).toBe(true);
      expect(await first.replay(reservation)).toBe("pending");
      time += 1_000;
      await first.finish(reservation, false);
      expect(await f.expiry(key)).toBe(pinExpiry);
      expect(await second.replay(reservation)).toBeNull();
      expect(await second.reserve(reservation)).toBe("new");
      const rowKey = `${prefix}:telemetry-reports:${reservation.reportId}`;
      const expiry = await f.expiry(rowKey);

      expect(expiry).toBeGreaterThan(Date.now());
      await second.finish(reservation, true);
      expect(await f.expiry(rowKey)).toBe(expiry);
      expect(await f.expiry(key)).toBe(pinExpiry + 1_000);
      expect(await first.reserve(reservation)).toBe("committed");
      expect(await first.replay(reservation)).toBe("committed");
      expect(await refusal(second.finish(reservation, false))).toBe(true);
      expect(await first.reserve(conflicting)).toBe("conflict");
    } finally {
      await f.close();
    }
  }
);

redisTest(
  "a full registry evicts the least recently renewed pin and keeps allocation atomic",
  async () => {
    const f = redisFixture();
    let time = Date.now();
    const options = { now: () => time, limits: { registrations: 2 } };
    const one = f.adapter(options);
    const two = f.adapter(options, f.other);
    const renewed = id(1);
    const older = id(2);
    const newcomer = id(3);

    try {
      const registeredAt = time;
      expect(await register(one, renewed)).toBe("new");
      const expiry = await f.expiry(pinKey(renewed));
      time += 1_000;
      expect(await register(two, older)).toBe("new");
      const keys = { ...registration.publicKeys, ed25519: "A".repeat(43) };

      expect(await two.register(renewed, keys, headers(), 17)).toBe("existing");
      expect(await two.getRegistration(renewed)).toMatchObject({
        publicKeys: registration.publicKeys,
        registeredAt,
      });
      expect(expiry).toBe(registeredAt + 30 * dayMs);
      expect(await f.expiry(pinKey(renewed))).toBe(expiry);

      time += 1_000;

      const reservation: Reservation = {
        dataset: "telemetry-reports",
        installationId: renewed,
        registeredAt,
        receivedAt: time,
        renewRegistration: true,
        reportId: crypto.randomUUID(),
        digest: "original",
        ttlSeconds: 60,
      };

      expect(await one.reserve(reservation)).toBe("new");
      await two.finish(reservation, true);
      time += 1_000;
      expect(await register(two, newcomer)).toBe("new");
      expect(await one.getRegistration(older)).toBeNull();
      expect(await one.getRegistration(renewed)).toMatchObject({ registeredAt });
      expect(await one.replay(reservation)).toBe("committed");

      const newer = id(4);
      const newest = id(5);
      time += 1_000;
      expect(await Promise.all([register(one, newer), register(two, newest)])).toEqual([
        "new",
        "new",
      ]);
      expect(await two.getRegistration(renewed)).toBeNull();
      expect(await two.getRegistration(newcomer)).toBeNull();
      expect(await f.redis.send("ZCARD", [index])).toBe(2);
    } finally {
      await f.close();
    }
  }
);

const registrationDay = (at: number) =>
  `${prefix}:registration:day:${new Date(at).toISOString().slice(0, 10)}`;

async function seedNetworkDay(
  f: ReturnType<typeof redisFixture>,
  source: Headers,
  at: number,
  count: number
) {
  const date = registrationDay(at);
  const network = sourceIdentity(source, true)?.network;

  if (network === undefined) throw new Error("Expected a test network");
  const digest = createHmac("sha256", "test-token").update(`${date}:${network}`).digest("hex");
  const networkKey = `${date}:network:${digest}`;
  const history = `${networkKey}:history`;
  const total = `${date}:total`;

  for (const key of [networkKey, history, total]) f.touched.add(key);
  await f.redis.send("INCRBY", [total, String(count)]);
  await f.redis.send("SET", [networkKey, String(count)]);
  await f.redis.send("ZADD", [
    history,
    ...Array.from({ length: count }, (_, i) => [String(at), String(i + 1)]).flat(),
  ]);
}

redisTest("nine exhausted IPv4 shares leave room for a new Host on a tenth network", async () => {
  const f = redisFixture();
  const now = () => receivedAt;
  const store = f.adapter({ now });
  const post = registerRoute(store.admit, store, now);

  try {
    for (let i = 0; i < 9; i++) await seedNetworkDay(f, headers(`198.51.${i}.3`), now(), 120);

    expect((await post(request(registration, headers("198.51.8.9")))).status).toBe(429);
    expect((await post(request(registration, headers("198.51.9.9")))).status).toBe(204);
    expect(await store.getRegistration(registration.installationId)).toMatchObject({
      registeredAt: now(),
    });
  } finally {
    await f.close();
  }
});

redisTest("the 50th registration shares a /48's rolling target across UTC days", async () => {
  const f = redisFixture();
  let time = today + hourMs;
  const now = () => time;
  const store = f.adapter({ now });
  const post = registerRoute(store.admit, store, now);
  const source = headers("2001:db8:1:ab::2");

  try {
    await seedNetworkDay(f, headers("2001:db8:1:7::1"), today - hourMs, 49);
    const challenge = await post(request(registration, source));

    expect(challenge.status).toBe(428);
    expect(challenge.headers.get("Telemetry-PoW-Bits")).toBe("23");
    expect(await challenge.json()).toMatchObject({ code: "proof_required" });
    expect(await store.getRegistration(registration.installationId)).toBeNull();

    time += dayMs - 2 * hourMs;
    expect((await post(request(registration, source))).status).toBe(204);
    expect(await store.getRegistration(registration.installationId)).toMatchObject({
      registeredAt: time,
    });
  } finally {
    await f.close();
  }
});

redisTest(
  "the sender solves the first raised target, and replay does not renew the pin",
  async () => {
    const f = redisFixture();
    const now = () => receivedAt;
    const store = f.adapter({ now });
    const post = registerRoute(store.admit, store, now);
    const attempts: number[] = [];

    try {
      for (let i = 1; i <= 8; i++) expect(await register(store, id(i))).toBe("new");

      const result = await postRegistration(
        async (_url, init) => {
          const source = new Headers(init.headers);
          source.set("x-vercel-forwarded-for", "203.0.113.178");

          const res = await post(
            new Request("https://telemetry.test/api", { ...init, headers: source })
          );

          attempts.push(res.status);

          return res;
        },
        "https://telemetry.test/api",
        registration,
        new AbortController().signal,
        now
      );

      expect(result.outcome).toBe("accepted");
      expect(attempts).toEqual([428, 204]);
      const expiry = await f.expiry(pinKey(registration.installationId));
      expect((await post(request(registration))).status).toBe(204);
      expect(await f.expiry(pinKey(registration.installationId))).toBe(expiry);
    } finally {
      await f.close();
    }
  },
  60_000
);

redisTest(
  "new registrations spend the /48 and deployment daily budgets, not replays or refusals",
  async () => {
    const f = redisFixture();
    const time = Date.now();
    let clock = time;

    const store = f.adapter({
      now: () => clock,
      limits: { registrationsPerNetworkDay: 1, registrationsFloodCeilingPerDay: 2 },
    });

    try {
      expect(await register(store, id(1), "2001:db8:1:1::1")).toBe("new");
      expect(await register(store, id(1), "2001:db8:1:2::1")).toBe("existing");
      expect(await register(store, id(2), "2001:db8:1:2::1")).toBe("limited");
      expect(await store.getRegistration(id(2))).toBeNull();
      expect(await register(store, id(3), "2001:db8:2:1::1")).toBe("new");
      expect(await register(store, id(4), "2001:db8:3:1::1")).toBe("limited");
      clock += dayMs;
      expect(await register(store, id(4), "2001:db8:3:1::1")).toBe("new");
    } finally {
      await f.close();
    }
  }
);

redisTest(
  "source admission shares counters within an IPv6 /64 and shields the /48 from a refused source",
  async () => {
    const f = redisFixture();
    const store = f.adapter({ now: () => receivedAt });

    try {
      for (let subnet = 1; subnet <= 4; subnet++) {
        for (let host = 1; host <= 15; host++) {
          const source = headers(`2001:db8:1:${subnet}::${host}`);
          source.set("x-forwarded-for", `198.51.100.${host}`);
          expect(await store.admit(source, "profiles")).toBe(true);
        }

        expect(await store.admit(headers(`2001:db8:1:${subnet}::ffff`), "profiles")).toBe(false);
      }

      expect(await store.admit(headers("2001:db8:1:5::1"), "profiles")).toBe(false);
      expect(await store.admit(headers("2001:db8:2:1::1"), "profiles")).toBe(true);
      expect(JSON.stringify([...f.touched])).not.toMatch(/2001:|198\.51\.100/);
    } finally {
      await f.close();
    }
  }
);

redisTest("invalid and refused sources cannot spend a valid Host's Report budget", async () => {
  const f = redisFixture();
  const store = f.adapter({ now: () => receivedAt, limits: { reportsPerMinute: 1 } });
  const { ingest, writes } = fakeAxiom();

  const post = reportsRoute({
    admit: store.admit,
    store,
    ingest,
    released: async () => true,
    seedIds: new Set(),
    now: () => receivedAt,
  });

  try {
    expect(await register(store)).toBe("new");

    const signed = await signedToday();

    for (let attempt = 0; attempt < 241; attempt++) {
      const response = await post(request({}));

      expect(response.status).toBe(attempt < 240 ? 400 : 429);
    }

    expect((await post(request(signed, headers("198.51.100.2")))).status).toBe(204);
    expect((await post(request(signed, headers("198.51.100.2")))).status).toBe(204);
    const next = await signReport({ hour: hour(receivedAt - hourMs) });

    expect((await post(request(next, headers("198.51.100.2")))).status).toBe(429);
    expect(writes).toHaveLength(1);
  } finally {
    await f.close();
  }
});

redisTest(
  "the upload capability has a global daily ceiling and cannot outlive its registration",
  async () => {
    const f = redisFixture();
    const time = Date.now();
    const initial = time - 7 * dayMs;
    const store = f.adapter({ now: () => initial, limits: { profilesPerDay: 1 } });

    const claim = {
      installationId: id(1),
      registeredAt: initial,
      receivedAt: time,
      expiresAt: time + 90_000,
      digest: "first",
    };

    try {
      expect(await register(store, claim.installationId)).toBe("new");
      expect(await register(store, id(2))).toBe("new");
      expect(await store.claimProfileDay({ ...claim, expiresAt: initial + 30 * dayMs + 1 })).toBe(
        "not_registered"
      );
      expect(await store.claimProfileDay(claim)).toBe("allowed");
      expect(await store.claimProfileDay(claim)).toBe("allowed");
      expect(await store.claimProfileDay({ ...claim, digest: "different" })).toBe("conflict");
      expect(await store.claimProfileDay({ ...claim, installationId: id(2) })).toBe("limited");
      expect(
        await store.claimProfileDay({
          ...claim,
          installationId: id(2),
          receivedAt: time + dayMs,
          expiresAt: time + dayMs + 90_000,
        })
      ).toBe("allowed");
    } finally {
      await f.close();
    }
  }
);

redisTest(
  "the daily crash cap ignores replay, counts ambiguous delivery and resets at UTC midnight",
  async () => {
    const f = redisFixture();
    let time = receivedAt;
    const store = f.adapter({ now: () => time, limits: { crashStacksPerInstallationDay: 2 } });
    const { ingest, writes } = fakeAxiom();

    const post = crashesRoute({
      store,
      admit: store.admit,
      released: async () => true,
      now: () => time,
      ingest: async (dataset, row) => {
        if (writes.length !== 1) return ingest(dataset, row);
        writes.push([dataset, row]);

        return "unknown";
      },
    });

    const crash = async (line: number) => {
      const report: CrashReport = {
        tag: "crash-uncaught",
        processKind: "daemon",
        appVersion: "1.2.3",
        channel: "stable",
        performanceClass: "low",
        hour: hour(receivedAt - 2 * hourMs),
        frames: [
          {
            package: "@polaris/daemon",
            file: "src/engine/session.ts",
            line,
            column: 1,
            fn: "restart",
          },
        ],
      };

      return {
        identity: registration,
        report,
        signatures: await sign(crashSigningBytes(report), identity),
      };
    };

    try {
      expect(await register(store)).toBe("new");
      const first = await crash(1);
      const second = await crash(2);
      const third = await crash(3);

      expect((await post(request(first))).status).toBe(204);
      expect((await post(request(second))).status).toBe(503);
      expect((await post(request(second))).status).toBe(503);
      expect((await post(request(first))).status).toBe(204);
      expect((await post(request(third))).status).toBe(429);
      expect(writes).toHaveLength(2);
      time += dayMs;
      expect((await post(request(third))).status).toBe(204);
      expect(writes).toHaveLength(3);
    } finally {
      await f.close();
    }
  }
);

redisTest("only allowlisted seed identities use the extended replay horizon", async () => {
  const f = redisFixture();
  const store = f.adapter({ now: () => receivedAt });
  const { ingest } = fakeAxiom();

  const options = {
    store,
    admit: store.admit,
    ingest,
    released: async () => true,
    now: () => receivedAt,
  };

  const live = reportsRoute({ ...options, seedIds: new Set() });
  const seed = reportsRoute({ ...options, seedIds: new Set([registration.installationId]) });

  try {
    expect(await register(store)).toBe("new");
    expect((await live(request(await signedToday()))).status).toBe(204);
    expect(
      (
        await seed(
          request(await signReport({ origin: "seed", hour: hour(receivedAt - 130 * dayMs) }))
        )
      ).status
    ).toBe(204);

    const ttl = await Promise.all(
      Array.from(f.touched)
        .filter((key) => key.startsWith(`${prefix}:telemetry-reports:`))
        .map((key) => f.redis.ttl(key))
    );

    const [liveTtl, seedTtl] = ttl;

    expect(liveTtl).toBeLessThan(8 * 86_400);
    expect(liveTtl).toBeGreaterThan(7 * 86_400);
    expect(seedTtl).toBeGreaterThan(200 * 86_400);
    expect(seedTtl).toBeLessThan(365 * 86_400);
  } finally {
    await f.close();
  }
});

redisTest(
  "daily Daemon heartbeats extend an idle Host's pin without changing its registration day",
  async () => {
    const f = redisFixture();
    const registeredAt = receivedAt - 29 * dayMs;
    let time = registeredAt;

    const now = () => time;
    const store = f.adapter({ now });
    const { ingest, writes } = fakeAxiom();

    const post = reportsRoute({
      store,
      admit: store.admit,
      ingest,
      released: async () => true,
      seedIds: new Set(),
      now,
    });

    const key = pinKey(registration.installationId);

    try {
      expect(await register(store)).toBe("new");
      expect(await f.expiry(key)).toBe(receivedAt + dayMs);
      time = receivedAt;
      expect((await post(request(await signedToday()))).status).toBe(204);
      expect(await f.expiry(key)).toBe(receivedAt + 30 * dayMs);
      time += dayMs;
      const tomorrow = await signReport({ hour: hour(time - 2 * hourMs) });

      expect((await post(request(tomorrow))).status).toBe(204);
      expect(await f.expiry(key)).toBe(time + 30 * dayMs);
      expect(await store.getRegistration(registration.installationId)).toMatchObject({
        registeredAt,
      });
      expect(writes).toHaveLength(2);
    } finally {
      await f.close();
    }
  }
);

redisTest(
  "runtime applies the configured daily Profile cap and falls back safely for invalid values",
  async () => {
    const f = redisFixture();
    const store = f.adapter({ now: () => receivedAt - 7 * dayMs });

    const env = {
      TELEMETRY_INGEST_ENABLED: "1",
      VERCEL: "1",
      KV_REST_API_URL: "https://redis.test",
      KV_REST_API_TOKEN: "test-token",
      TELEMETRY_R2_ACCOUNT_ID: "c".repeat(32),
      TELEMETRY_R2_BUCKET: "telemetry-profiles",
      TELEMETRY_R2_ACCESS_KEY_ID: "test-key",
      TELEMETRY_R2_SECRET_ACCESS_KEY: "test-secret",
    };

    const upload = {
      identity: registration,
      profileId: ProfileId.make("d".repeat(32)),
      byteLength: 1_000,
      sha256Hex: "e".repeat(64),
      expiresAtUnixSeconds: receivedAt / 1_000 + 60,
    };

    const body = { ...upload, signatures: await sign(profileSigningBytes(upload), identity) };

    const route = (value: string) =>
      createTelemetryRoutes(
        { ...env, TELEMETRY_PROFILE_DAILY_LIMIT: value },
        f.redisFetch(),
        () => receivedAt
      ).profiles;

    const counter = `${prefix}:budget:profiles:${new Date(today).toISOString().slice(0, 10)}`;

    try {
      expect(await register(store)).toBe("new");
      f.touched.add(counter);
      await f.redis.set(counter, "1");
      expect((await route("1")(request(body))).status).toBe(429);
      await f.redis.set(counter, "127");
      expect((await route("999")(request(body))).status).toBe(200);
      expect(await f.redis.get(counter)).toBe("128");
    } finally {
      await f.close();
    }
  }
);
