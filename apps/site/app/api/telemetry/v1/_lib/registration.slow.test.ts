import { expect, test } from "bun:test";
import type { InstallationId } from "@polaris/telemetry";
import { registerRoute } from "./identity";
import { id, redisFixture, register } from "./redis-test-fixture";
import { createTelemetryRoutes } from "./runtime";
import type { TelemetryStore } from "./store";
import { registration, request } from "./test-fixtures";

const url = process.env.POLARIS_TEST_TELEMETRY_REDIS_URL ?? "";

const redisTest = test.skipIf(!url);

const dayMs = 86_400_000;

const midday = () => Math.floor(Date.now() / dayMs) * dayMs + dayMs / 2;

async function confirmLiveReport(
  store: TelemetryStore,
  installationId: InstallationId,
  receivedAt: number
) {
  const pin = await store.getRegistration(installationId);

  if (!pin) throw new Error("Expected a pin for the Report");

  const reservation = {
    dataset: "telemetry-reports",
    installationId,
    registeredAt: pin.registeredAt,
    receivedAt,
    renewRegistration: true,
    reportId: crypto.randomUUID(),
    digest: "live",
    ttlSeconds: 60,
  } as const;

  expect(await store.reserve(reservation)).toBe("new");
  await store.finish(reservation, true);
}

redisTest("a pin renewed every 25 days is evicted before a new Host is refused", async () => {
  const f = redisFixture(url);
  const start = midday();
  let time = start;
  const now = () => time;
  const store = f.adapter({ now, limits: { registrations: 2 } });
  const [oldest, newer] = [id(1), id(2)];
  const post = registerRoute(store.admit, store, now);

  try {
    expect(await register(store, oldest)).toBe("new");
    expect(await register(store, newer)).toBe("new");

    for (let day = 0; day <= 50; day += 25) {
      time = start + day * dayMs;
      await confirmLiveReport(store, oldest, time);
      await confirmLiveReport(store, newer, ++time);
    }

    expect((await post(request(registration))).status).toBe(204);
    expect(await store.getRegistration(oldest)).toBeNull();
    expect(await store.getRegistration(newer)).not.toBeNull();
    expect(await store.getRegistration(registration.installationId)).not.toBeNull();
  } finally {
    await f.close();
  }
});

redisTest("a Host reporting daily keeps its pin after three quiet days", async () => {
  const f = redisFixture(url);
  const start = midday();
  let time = start;
  const now = () => time;
  const store = f.adapter({ now, limits: { registrations: 2 } });
  const [daily, sparse] = [id(1), id(2)];
  const post = registerRoute(store.admit, store, now);

  try {
    expect(await register(store, daily)).toBe("new");
    expect(await register(store, sparse)).toBe("new");

    for (let day = 0; day < 3; day++) {
      time = start + day * dayMs;
      await confirmLiveReport(store, daily, time);
    }

    time += 3 * dayMs;

    for (let report = 0; report < 3; report++) {
      await confirmLiveReport(store, sparse, time++);
    }

    expect((await post(request(registration))).status).toBe(204);
    expect(await store.getRegistration(sparse)).toBeNull();
    expect(await store.getRegistration(daily)).toMatchObject({ registeredAt: start });
    await confirmLiveReport(store, daily, time);
  } finally {
    await f.close();
  }
});

redisTest("an active pin stops blocking admission when its third Report day ages out", async () => {
  const f = redisFixture(url);
  const start = midday();
  let time = start;
  const now = () => time;
  const store = f.adapter({ now, limits: { registrations: 1 } });
  const incumbent = id(1);
  const post = registerRoute(store.admit, store, now);

  try {
    expect(await register(store, incumbent)).toBe("new");

    for (const day of [0, 1, 2, 27]) {
      time = start + day * dayMs;
      await confirmLiveReport(store, incumbent, time);
    }

    time = start + 31 * dayMs - dayMs / 2 - 1;
    expect((await post(request(registration))).status).toBe(429);
    expect(await store.getRegistration(incumbent)).toMatchObject({ registeredAt: start });
    time++;
    expect((await post(request(registration))).status).toBe(204);
    expect(await store.getRegistration(incumbent)).toBeNull();
  } finally {
    await f.close();
  }
});

redisTest(
  "stale pins are evicted by renewal time across different protection deadlines",
  async () => {
    const f = redisFixture(url);
    const start = midday();
    let time = start;
    const store = f.adapter({ now: () => time, limits: { registrations: 3 } });
    const [earlyDeadline, olderRenewal, neverProtected] = [id(1), id(2), id(3)];

    try {
      expect(await register(store, earlyDeadline)).toBe("new");
      expect(await register(store, olderRenewal)).toBe("new");
      expect(await register(store, neverProtected)).toBe("new");

      for (const [day, installationId] of [
        [0, earlyDeadline],
        [1, earlyDeadline],
        [1, olderRenewal],
        [2, earlyDeadline],
        [2, olderRenewal],
        [3, olderRenewal],
        [25, olderRenewal],
        [28, neverProtected],
        [29, earlyDeadline],
      ] as const) {
        time = start + day * dayMs;
        await confirmLiveReport(store, installationId, time);
      }

      time = start + 32 * dayMs;
      expect(await register(store, id(4))).toBe("new");
      expect(await store.getRegistration(olderRenewal)).toBeNull();
      expect(await store.getRegistration(earlyDeadline)).not.toBeNull();
      expect(await register(store, id(5))).toBe("new");
      expect(await store.getRegistration(id(4))).toBeNull();
      await confirmLiveReport(store, id(5), time);
      expect(await register(store, id(6))).toBe("new");
      expect(await store.getRegistration(neverProtected)).toBeNull();
      expect(await store.getRegistration(earlyDeadline)).not.toBeNull();
    } finally {
      await f.close();
    }
  }
);

redisTest(
  "runtime applies a valid registration cap and falls back for malformed values",
  async () => {
    for (const limit of ["1", "1.0", "1000001"]) {
      const f = redisFixture(url);
      const now = midday;
      const store = f.adapter({ now });
      const incumbent = id(1);

      const { register: post } = createTelemetryRoutes(
        {
          KV_REST_API_URL: "https://redis.test",
          KV_REST_API_TOKEN: "test-token",
          TELEMETRY_INGEST_ENABLED: "1",
          TELEMETRY_RATE_LIMIT_SECRET: "test-source-secret",
          TELEMETRY_REGISTRATION_LIMIT: limit,
        },
        f.redisFetch(),
        now
      );

      try {
        expect(await register(store, incumbent)).toBe("new");
        expect((await post(request(registration))).status).toBe(204);
        expect((await store.getRegistration(incumbent)) === null).toBe(limit === "1");
      } finally {
        await f.close();
      }
    }
  }
);
