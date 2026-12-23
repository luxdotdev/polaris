import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InstallationId } from "@polaris/telemetry";
import { createDelivery, HOUR_MS, identityFiles } from "@polaris/telemetry/send";
import { registerRoute } from "./identity";
import { id, redisFixture, register } from "./redis-test-fixture";
import { reportsRoute } from "./reports";
import { createTelemetryRoutes } from "./runtime";
import type { TelemetryStore } from "./store";
import { fakeAxiom, registration, report, request } from "./test-fixtures";

const url = process.env.POLARIS_TEST_TELEMETRY_REDIS_URL ?? "";

const database = 2;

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
  const f = redisFixture(url, database);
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
  const f = redisFixture(url, database);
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

redisTest(
  "a newer renewal loses protection at UTC midnight when its third day ages out",
  async () => {
    const f = redisFixture(url, database);
    const start = midday();
    let time = start;
    const store = f.adapter({ now: () => time, limits: { registrations: 2 } });
    const [aging, protectedPin] = [id(1), id(2)];

    try {
      expect(await register(store, aging)).toBe("new");
      expect(await register(store, protectedPin)).toBe("new");

      for (const [day, installationId] of [
        [0, aging],
        [1, aging],
        [2, aging],
        [2, protectedPin],
        [3, protectedPin],
        [4, protectedPin],
        [27, aging],
      ] as const) {
        time = start + day * dayMs;
        await confirmLiveReport(store, installationId, time);
      }

      time = start + 31 * dayMs - dayMs / 2;
      expect(await register(store, id(3))).toBe("new");
      expect(await store.getRegistration(aging)).toBeNull();
      expect(await store.getRegistration(protectedPin)).not.toBeNull();
    } finally {
      await f.close();
    }
  }
);

redisTest(
  "a full registry evicts never-confirmed, then unprotected, then protected pins",
  async () => {
    const f = redisFixture(url, database);
    const start = midday();
    let time = start;
    const now = () => time;
    const store = f.adapter({ now, limits: { registrations: 4 } });

    const [olderProtected, fresherProtected, unprotected, neverConfirmed, replacement] = [
      id(3),
      id(1),
      id(2),
      id(4),
      id(5),
    ];

    const post = registerRoute(store.admit, store, now);

    try {
      for (const pin of [olderProtected, fresherProtected, unprotected, neverConfirmed]) {
        expect(await register(store, pin)).toBe("new");
      }

      for (const [day, pin] of [
        [0, fresherProtected],
        [0, unprotected],
        [1, olderProtected],
        [2, olderProtected],
        [2, fresherProtected],
        [3, olderProtected],
        [4, fresherProtected],
      ] as const) {
        time = start + day * dayMs;
        await confirmLiveReport(store, pin, time);
      }

      expect(await register(store, replacement)).toBe("new");
      expect(await store.getRegistration(neverConfirmed)).toBeNull();

      for (const day of [4, 5, 6]) {
        time = start + day * dayMs;
        await confirmLiveReport(store, replacement, time);
      }

      const lastSlot = id(6);
      expect(await register(store, lastSlot)).toBe("new");
      expect(await store.getRegistration(unprotected)).toBeNull();

      for (const day of [6, 7, 8]) {
        time = start + day * dayMs;
        await confirmLiveReport(store, lastSlot, time);
      }

      expect((await post(request(registration))).status).toBe(204);
      expect(await store.getRegistration(olderProtected)).toBeNull();

      for (const survivor of [
        fresherProtected,
        replacement,
        lastSlot,
        registration.installationId,
      ]) {
        expect(await store.getRegistration(survivor)).not.toBeNull();
      }
    } finally {
      await f.close();
    }
  }
);

redisTest(
  "lowering the cap admits new pins without growing the registry or bulk eviction",
  async () => {
    const f = redisFixture(url, database);
    const now = midday;
    const previous = f.adapter({ now, limits: { registrations: 2 } });
    const store = f.adapter({ now, limits: { registrations: 1 } });
    const [older, newer] = [id(1), id(2)];

    try {
      expect(await register(previous, older)).toBe("new");
      expect(await register(previous, newer)).toBe("new");
      expect((await registerRoute(store.admit, store, now)(request(registration))).status).toBe(
        204
      );
      expect(await store.getRegistration(older)).toBeNull();
      expect(await store.getRegistration(newer)).not.toBeNull();
      expect(await store.getRegistration(registration.installationId)).not.toBeNull();
    } finally {
      await f.close();
    }
  }
);

redisTest(
  "stale pins are evicted by renewal time across different protection deadlines",
  async () => {
    const f = redisFixture(url, database);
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

redisTest("an evicted sender registers again once and delivers its queued Reports", async () => {
  const f = redisFixture(url, database);
  const root = mkdtempSync(join(tmpdir(), "polaris-telemetry-evicted-"));
  const queuePath = join(root, "reports.json");
  const start = midday();
  let time = start;
  const now = () => time;
  const store = f.adapter({ now, limits: { registrations: 1 } });
  const identity = identityFiles(root, now);
  const { ingest, writes } = fakeAxiom();
  const postRegistration = registerRoute(store.admit, store, now);

  const postReport = reportsRoute({
    store,
    admit: store.admit,
    ingest,
    released: async () => true,
    seedIds: new Set(),
    now,
  });

  const registrationUrl = "https://telemetry.test/register";
  const registrations: number[] = [];

  const delivery = createDelivery(
    {
      queuePath,
      now,
      identity,
      registrationUrl,
      reportUrl: "https://telemetry.test/reports",
      request: async (url, init) => {
        const headers = new Headers(init.headers);
        headers.set("x-vercel-forwarded-for", "203.0.113.178");
        const req = new Request(url, { ...init, headers });

        if (url !== registrationUrl) return postReport(req);
        const response = await postRegistration(req);

        registrations.push(response.status);

        return response;
      },
    },
    {
      state: "sending",
      reason: null,
      collect: true,
      send: true,
      lockedOff: false,
      tiers: { usageMetrics: true, cpuProfiles: false, crashReports: false },
    }
  );

  try {
    const { installationId } = await identity.getOrCreate();

    const collect = (...hours: number[]) => ({
      collect: async () =>
        hours.map((ago) => ({
          ...report,
          hour: new Date(time - ago * HOUR_MS).toISOString().replace(".000Z", "Z"),
        })),
    });

    await delivery.tick(collect(1));
    expect(writes).toHaveLength(1);
    expect(await store.getRegistration(installationId)).toMatchObject({ registeredAt: start });

    for (const day of [1, 2]) {
      time = start + day * dayMs;
      await confirmLiveReport(store, installationId, time);
    }

    expect(await register(store, id(1))).toBe("new");
    expect(await store.getRegistration(installationId)).toBeNull();
    await delivery.tick(collect(2, 1));
    await delivery.tick(undefined);
    expect(delivery.status().queuedReports).toBe(2);
    expect(registrations).toEqual([204]);
    expect(writes).toHaveLength(1);

    time += HOUR_MS;
    await delivery.tick(undefined);
    expect(await store.getRegistration(installationId)).toMatchObject({ registeredAt: time });
    expect(registrations).toEqual([204, 204]);
    expect(delivery.status().queuedReports).toBe(0);
    expect(writes).toHaveLength(3);
  } finally {
    rmSync(root, { recursive: true, force: true });
    await f.close();
  }
});

redisTest(
  "runtime applies a valid registration cap and falls back for malformed values",
  async () => {
    for (const limit of ["1", "1.0", "1000001"]) {
      const f = redisFixture(url, database);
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
