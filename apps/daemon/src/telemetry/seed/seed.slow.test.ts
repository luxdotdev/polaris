import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { chmodSync, statSync } from "node:fs";
import { join } from "node:path";
import { TelemetryInstallationId } from "@polaris/protocol";
import {
  checkPlausible,
  decodeSignedTelemetryEnvelope,
  InstallationIdentityPublic,
  REGISTRATION_POW_HEADER,
  REGISTRATION_POW_STATUS,
  TELEMETRY_INGEST_URL,
  TELEMETRY_REGISTER_URL,
  verifyEnvelope,
  verifyIdentity,
} from "@polaris/telemetry";
import { identityFiles } from "@polaris/telemetry/send";
import { Schema } from "effect";
import { tempDir } from "../../platform/tempDir.testing.ts";
import { runTelemetryCommand, seedTelemetry, seedTelemetryDir } from "./index.ts";
import { createSeedFixture, persistSeedConsent, RELEASE_SEED_MAIN } from "./seed.testing.ts";

const NOW_MS = Date.parse("2026-12-09T12:30:00.000Z");

interface FakeIngestOptions {
  readonly reportResponses?: Array<Response>;
  readonly registrationResponses?: Array<Response>;
  readonly minRegistrationBits?: number;
}

const startFakeIngest = (options: FakeIngestOptions = {}) => {
  const registrationPath = new URL(TELEMETRY_REGISTER_URL).pathname;
  const reportsPath = new URL(TELEMETRY_INGEST_URL).pathname;
  const registrations: Array<InstallationIdentityPublic> = [];
  const received: Array<ReturnType<typeof decodeSignedTelemetryEnvelope>> = [];
  const seenKeys = new Map<string, string>();
  const scriptedReports = [...(options.reportResponses ?? [])];
  const scriptedRegistrations = [...(options.registrationResponses ?? [])];
  let totalRequests = 0;

  const decodeRegistration = Schema.decodeUnknownSync(InstallationIdentityPublic, {
    onExcessProperty: "error",
  });

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      totalRequests += 1;
      const path = new URL(request.url).pathname;

      if (request.method !== "POST") return new Response(null, { status: 405 });
      const payload = await request.json();

      if (path === registrationPath) {
        const registration = decodeRegistration(payload);

        if (!verifyIdentity(registration, { registration: true })) {
          return new Response(null, { status: 422 });
        }

        const scriptedReg = scriptedRegistrations.shift();

        if (scriptedReg !== undefined) return scriptedReg;

        if (
          options.minRegistrationBits !== undefined &&
          registration.pow.difficultyBits < options.minRegistrationBits
        ) {
          return new Response(null, {
            status: REGISTRATION_POW_STATUS,
            headers: { [REGISTRATION_POW_HEADER]: String(options.minRegistrationBits) },
          });
        }

        registrations.push(registration);

        return new Response(null, { status: 204 });
      }

      if (path !== reportsPath) return new Response(null, { status: 404 });

      if (!verifyEnvelope(payload)) return new Response(null, { status: 401 });
      const scripted = scriptedReports.shift();

      if (scripted !== undefined) return scripted;

      const envelope = decodeSignedTelemetryEnvelope(payload);
      const key = `${envelope.report.installationId}:${envelope.report.hour}`;
      const digest = JSON.stringify(envelope.report);
      const existing = seenKeys.get(key);

      if (existing !== undefined && existing !== digest) {
        return Response.json({ code: "report_conflict" }, { status: 409 });
      }

      seenKeys.set(key, digest);
      received.push(envelope);

      return new Response(null, { status: 204 });
    },
  });

  return {
    registrations,
    received,
    requestCount: () => totalRequests,
    registrationUrl: new URL(registrationPath, server.url).href,
    reportUrl: new URL(reportsPath, server.url).href,
    close: () => server.stop(true),
  };
};

describe("telemetry seed end-to-end delivery, dedicated seed ID, adaptive 428 PoW, and idempotency", () => {
  let originalMain: string;

  beforeEach(() => {
    originalMain = Bun.main;
    Reflect.set(Bun, "main", RELEASE_SEED_MAIN);
  });

  afterEach(() => {
    Reflect.set(Bun, "main", originalMain);
  });
  test("uses a dedicated seed Installation ID via --print-id separate from the Host's live ID, registers, sends origin: seed Reports, and is idempotent per (Installation ID, hour)", async () => {
    const root = tempDir();
    const stateDbPath = join(root, "state.sqlite");
    const usageDbPath = join(root, "usage.sqlite");
    createSeedFixture({ stateDbPath, usageDbPath, includeErrors: true });

    // Create a live Daemon identity first to prove seed never shares or mutates it.
    const liveIdentity = identityFiles(join(root, "telemetry"), () => NOW_MS);
    const liveKeys = await liveIdentity.getOrCreate();

    const printed: Array<string> = [];
    const printErrors: Array<string> = [];

    const refuseNetwork = () => {
      throw new Error("--print-id must not contact ingest");
    };

    const request = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(async () => refuseNetwork(), { preconnect: refuseNetwork })
    );

    try {
      const printCode = await runTelemetryCommand(
        ["seed", "--print-id", "--home", root],
        {
          out: (line) => printed.push(line),
          err: (line) => printErrors.push(line),
        },
        { env: {}, now: () => NOW_MS }
      );

      expect(request).not.toHaveBeenCalled();
      expect(printCode).toBe(0);
    } finally {
      request.mockRestore();
    }

    expect(printErrors).toEqual([]);
    const rawSeedId = printed[0]!;
    expect(rawSeedId).toMatch(/^[0-9a-f]{32}$/);
    const seedId = TelemetryInstallationId.make(rawSeedId);
    expect(seedId).not.toBe(liveKeys.installationId);
    expect(await liveIdentity.peekId()).toBe(liveKeys.installationId);

    // A second --print-id returns the same persisted seed Installation ID, and --dry-run prints it.
    const printedAgain: Array<string> = [];

    expect(
      await runTelemetryCommand(
        ["seed", "--print-id", "--json", "--home", root],
        { out: (line) => printedAgain.push(line), err: () => {} },
        { env: {}, now: () => NOW_MS, version: "0.14.0" }
      )
    ).toBe(0);
    expect(
      Schema.decodeUnknownSync(
        Schema.fromJsonString(Schema.Struct({ installationId: Schema.String }))
      )(printedAgain[0]!).installationId
    ).toBe(seedId);

    const dryOut: Array<string> = [];

    expect(
      await runTelemetryCommand(
        ["seed", "--since", "2026-12-07", "--dry-run", "--home", root],
        { out: (line) => dryOut.push(line), err: () => {} },
        { env: {}, now: () => NOW_MS, version: "0.14.0" }
      )
    ).toBe(0);
    expect(dryOut.join("\n")).toContain(`Seed Installation ID: ${seedId}`);

    chmodSync(stateDbPath, 0o444);
    chmodSync(usageDbPath, 0o444);

    persistSeedConsent(root, { explicit: true, usageMetrics: true, crashReports: false });
    const server = startFakeIngest();

    try {
      const first = await seedTelemetry({
        sinceHour: "2026-12-07T00:00:00Z",
        home: root,
        version: "0.14.0",
        env: {},
        now: () => NOW_MS,
        registrationUrl: server.registrationUrl,
        reportUrl: server.reportUrl,
      });

      expect(first.status).toBe("completed");

      if (first.status !== "completed") throw new Error("expected completed result");
      expect(first.ok).toBe(true);
      expect(first.sent).toBe(2);
      expect(first.skipped).toBe(0);
      expect(first.installationId).toBe(seedId);
      expect(server.registrations).toHaveLength(1);
      expect(server.registrations[0]!.installationId).toBe(seedId);
      expect(server.received).toHaveLength(2);

      for (const envelope of server.received) {
        expect(envelope.report.origin).toBe("seed");
        expect(envelope.report.kind === "hourly" && envelope.report.errors).toEqual([]);
        expect(envelope.report.installationId).toBe(seedId);
        expect(checkPlausible(envelope.report, { now: NOW_MS }).ok).toBe(true);
      }

      expect(server.received.map((e) => e.report.hour)).toEqual([
        "2026-12-07T10:00:00Z",
        "2026-12-08T14:00:00Z",
      ]);

      if (process.platform !== "win32") {
        const seedDir = seedTelemetryDir(root);
        expect(statSync(join(seedDir, "identity.json")).mode & 0o777).toBe(0o600);
        expect(statSync(join(seedDir, "seeded.json")).mode & 0o777).toBe(0o600);
      }

      // Immediate rerun sends zero HTTP requests.
      const requestsBeforeRerun = server.requestCount();

      const rerun = await seedTelemetry({
        sinceHour: "2026-12-07T00:00:00Z",
        home: root,
        version: "0.14.0",
        env: {},
        now: () => NOW_MS,
        registrationUrl: server.registrationUrl,
        reportUrl: server.reportUrl,
      });

      expect(rerun.status).toBe("completed");

      if (rerun.status !== "completed") throw new Error("expected completed rerun");
      expect(rerun.ok).toBe(true);
      expect(rerun.sent).toBe(0);
      expect(rerun.skipped).toBe(2);
      expect(server.requestCount()).toBe(requestsBeforeRerun);

      // Widening --since sends only the newly uncovered earlier hour (2026-12-01T08:00:00Z).
      const widened = await seedTelemetry({
        sinceHour: "2026-12-01T00:00:00Z",
        home: root,
        version: "0.14.0",
        env: {},
        now: () => NOW_MS,
        registrationUrl: server.registrationUrl,
        reportUrl: server.reportUrl,
      });

      expect(widened.status).toBe("completed");

      if (widened.status !== "completed") throw new Error("expected completed widened run");
      expect(widened.ok).toBe(true);
      expect(widened.sent).toBe(1);
      expect(widened.skipped).toBe(2);
      expect(server.received.at(-1)?.report.hour).toBe("2026-12-01T08:00:00Z");

      // Rotating the seed Installation ID allows seeding under the new seed ID while live ID stays unchanged.
      await identityFiles(seedTelemetryDir(root), () => NOW_MS).reset();

      const afterReset = await seedTelemetry({
        sinceHour: "2026-12-07T00:00:00Z",
        home: root,
        version: "0.14.0",
        env: {},
        now: () => NOW_MS,
        registrationUrl: server.registrationUrl,
        reportUrl: server.reportUrl,
      });

      expect(afterReset.status).toBe("completed");

      if (afterReset.status !== "completed") throw new Error("expected completed post-reset run");
      expect(afterReset.ok).toBe(true);
      expect(afterReset.sent).toBe(2);
      expect(afterReset.skipped).toBe(0);
      expect(afterReset.installationId).not.toBe(seedId);
      expect(afterReset.installationId).not.toBe(liveKeys.installationId);
      expect(await liveIdentity.peekId()).toBe(liveKeys.installationId);
      expect(server.registrations).toHaveLength(2);
    } finally {
      chmodSync(stateDbPath, 0o644);
      chmodSync(usageDbPath, 0o644);
      await server.close();
    }
  }, 60_000);

  test("stops before posting Reports if usage metrics are turned off during registration", async () => {
    const home = tempDir();
    createSeedFixture({
      stateDbPath: join(home, "state.sqlite"),
      usageDbPath: join(home, "usage.sqlite"),
    });
    persistSeedConsent(home);
    const requests: Array<string> = [];

    const result = await seedTelemetry({
      sinceHour: "2026-12-07T00:00:00Z",
      home,
      env: {},
      now: () => NOW_MS,
      request: async (url) => {
        requests.push(url);

        if (url === TELEMETRY_REGISTER_URL) {
          persistSeedConsent(home, { explicit: true, usageMetrics: false });
        }

        return new Response(null, { status: 204 });
      },
    });

    expect(requests).toEqual([TELEMETRY_REGISTER_URL]);
    expect(result).toMatchObject({ status: "completed", ok: false, sent: 0 });
    expect(result.status === "completed" && result.error).toContain("Usage metrics");
  }, 60_000);

  test("aborts a Report already being posted when Usage Metrics are turned off", async () => {
    const home = tempDir();
    createSeedFixture({
      stateDbPath: join(home, "state.sqlite"),
      usageDbPath: join(home, "usage.sqlite"),
    });
    persistSeedConsent(home);
    const reasons: Array<string> = [];

    const result = await seedTelemetry({
      sinceHour: "2026-12-07T00:00:00Z",
      home,
      env: {},
      now: () => NOW_MS,
      request: async (url, { signal }) => {
        if (url === TELEMETRY_REGISTER_URL) return new Response(null, { status: 204 });
        persistSeedConsent(home, { explicit: true, usageMetrics: false });

        return new Promise<Response>((_, reject) => {
          signal?.addEventListener("abort", () => {
            reasons.push(String(signal.reason));
            reject(signal.reason);
          });
        });
      },
    });

    // The request's own timeout would abort it too, with another reason.
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toContain("Usage metrics is off");
    expect(result).toMatchObject({ status: "completed", ok: false, sent: 0 });
    expect(result.status === "completed" && result.error).toContain("Usage metrics is off");
  }, 60_000);

  test("solves adaptive 428 Telemetry-PoW-Bits registration via @polaris/telemetry/send and respects the PoW time budget", async () => {
    const root = tempDir();
    createSeedFixture({
      stateDbPath: join(root, "state.sqlite"),
      usageDbPath: join(root, "usage.sqlite"),
    });

    persistSeedConsent(root);

    // Server demands 18-bit PoW via 428 Telemetry-PoW-Bits on initial 17-bit registration.
    const server = startFakeIngest({ minRegistrationBits: 18 });

    try {
      const res = await seedTelemetry({
        sinceHour: "2026-12-07T00:00:00Z",
        home: root,
        version: "0.14.0",
        env: {},
        now: () => NOW_MS,
        registrationUrl: server.registrationUrl,
        reportUrl: server.reportUrl,
      });

      expect(res.status).toBe("completed");

      if (res.status !== "completed") throw new Error("expected completed");
      expect(res.ok).toBe(true);
      expect(res.sent).toBe(2);
      expect(server.registrations).toHaveLength(1);
      expect(server.registrations[0]!.pow.difficultyBits).toBe(18);
      expect(server.received).toHaveLength(2);
    } finally {
      await server.close();
    }

    // Exceeding the PoW time budget on 428 defers registration cleanly without hanging.
    const deferredRoot = tempDir();
    createSeedFixture({
      stateDbPath: join(deferredRoot, "state.sqlite"),
      usageDbPath: join(deferredRoot, "usage.sqlite"),
    });

    persistSeedConsent(deferredRoot);

    const hardServer = startFakeIngest({
      registrationResponses: [
        new Response(null, {
          status: REGISTRATION_POW_STATUS,
          headers: { [REGISTRATION_POW_HEADER]: "26" },
        }),
      ],
    });

    try {
      const deferred = await seedTelemetry({
        sinceHour: "2026-12-07T00:00:00Z",
        home: deferredRoot,
        version: "0.14.0",
        env: {},
        now: () => NOW_MS,
        registrationUrl: hardServer.registrationUrl,
        reportUrl: hardServer.reportUrl,
        // Spent before any hash, so neither a fast machine nor a lucky nonce can finish in time.
        registrationBudgetMs: 0,
        maxRetries: 1,
        sleep: async () => {},
      });

      expect(deferred.status).toBe("completed");

      if (deferred.status !== "completed") throw new Error("expected completed");
      expect(deferred.ok).toBe(false);
      expect(deferred.sent).toBe(0);
      expect(deferred.error).toContain("deferred");
    } finally {
      await hardServer.close();
    }
  }, 60_000);

  test("recovers from 401 not_registered and 429 retry, handles 409 conflicts, and fails fast on 403", async () => {
    const root = tempDir();
    createSeedFixture({
      stateDbPath: join(root, "state.sqlite"),
      usageDbPath: join(root, "usage.sqlite"),
    });

    persistSeedConsent(root);

    const server = startFakeIngest({
      reportResponses: [
        Response.json({ code: "not_registered" }, { status: 401 }),
        new Response(null, { status: 429, headers: { "retry-after": "1" } }),
        new Response(null, { status: 204 }),
        Response.json({ code: "report_conflict" }, { status: 409 }),
      ],
    });

    const sleeps: Array<number> = [];

    try {
      const res = await seedTelemetry({
        sinceHour: "2026-12-07T00:00:00Z",
        home: root,
        version: "0.14.0",
        env: {},
        now: () => NOW_MS,
        registrationUrl: server.registrationUrl,
        reportUrl: server.reportUrl,
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      });

      expect(res.status).toBe("completed");

      if (res.status !== "completed") throw new Error("expected completed");
      expect(res.ok).toBe(true);
      expect(res.sent).toBe(1);
      expect(res.conflicts).toBe(1);
      expect(server.registrations).toHaveLength(2);
      expect(sleeps.length).toBeGreaterThanOrEqual(1);
    } finally {
      await server.close();
    }

    // Separate Host receiving 403 seed_forbidden fails fast on first report and names seed Installation ID.
    const forbiddenRoot = tempDir();
    createSeedFixture({
      stateDbPath: join(forbiddenRoot, "state.sqlite"),
      usageDbPath: join(forbiddenRoot, "usage.sqlite"),
    });

    persistSeedConsent(forbiddenRoot);

    const forbiddenServer = startFakeIngest({
      reportResponses: [Response.json({ code: "seed_forbidden" }, { status: 403 })],
    });

    try {
      const res = await seedTelemetry({
        sinceHour: "2026-12-07T00:00:00Z",
        home: forbiddenRoot,
        version: "0.14.0",
        env: {},
        now: () => NOW_MS,
        registrationUrl: forbiddenServer.registrationUrl,
        reportUrl: forbiddenServer.reportUrl,
      });

      expect(res.status).toBe("completed");

      if (res.status !== "completed" || res.installationId === null) {
        throw new Error("expected completed with installationId");
      }

      expect(res.ok).toBe(false);
      expect(res.sent).toBe(0);
      expect(res.failed).toBe(1);
      expect(res.error).toContain("HTTP 403");
      expect(res.error).toContain("TELEMETRY_SEED_INSTALLATION_IDS");
      expect(res.error).toContain(res.installationId);
      // Stopped after first 403 rather than posting remaining reports (1 register + 1 report = 2).
      expect(forbiddenServer.requestCount()).toBe(2);
    } finally {
      await forbiddenServer.close();
    }
  }, 60_000);

  test("`polaris telemetry seed --since <date> --dry-run` works from src/main.ts", async () => {
    const root = tempDir();
    createSeedFixture({
      stateDbPath: join(root, "state.sqlite"),
      usageDbPath: join(root, "usage.sqlite"),
    });

    const env = { ...process.env };
    delete env.DO_NOT_TRACK;
    delete env.POLARIS_TELEMETRY;
    delete env.CI;

    const proc = Bun.spawn(
      [
        "bun",
        join(import.meta.dir, "../../main.ts"),
        "telemetry",
        "seed",
        "--since",
        "2026-12-07",
        "--until",
        "2026-12-09",
        "--dry-run",
        "--home",
        root,
      ],
      { env, stdout: "pipe", stderr: "pipe" }
    );

    const [code, stdout, stderr] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);

    expect(code).toBe(0);
    expect(stderr).toBe("");
    expect(stdout).toContain("Dry run: no Telemetry Reports sent.");
    expect(stdout).toContain("2026-12-07T10:00:00Z");
    expect(stdout).toContain("2026-12-08T14:00:00Z");
    expect(stdout).toContain("Total: 2 hours, 3 turns");
  }, 60_000);
});
