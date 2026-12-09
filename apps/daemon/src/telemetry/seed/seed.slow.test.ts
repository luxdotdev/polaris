import { describe, expect, test } from "bun:test";
import { chmodSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  checkPlausible,
  decodeSignedTelemetryEnvelope,
  InstallationIdentityPublic,
  TELEMETRY_INGEST_URL,
  TELEMETRY_REGISTER_URL,
  verifyEnvelope,
  verifyIdentity,
} from "@polaris/telemetry";
import { Schema } from "effect";
import { tempDir } from "../../platform/tempDir.testing.ts";
import { identityFiles } from "../send/identity.ts";
import { seedTelemetry } from "./index.ts";
import { createSeedFixture } from "./seed.testing.ts";

const NOW_MS = Date.parse("2026-12-09T12:30:00.000Z");

const startFakeIngest = (scriptedReportResponses: Array<Response> = []) => {
  const registrationPath = new URL(TELEMETRY_REGISTER_URL).pathname;
  const reportsPath = new URL(TELEMETRY_INGEST_URL).pathname;
  const registrations: Array<InstallationIdentityPublic> = [];
  const received: Array<ReturnType<typeof decodeSignedTelemetryEnvelope>> = [];
  const seenKeys = new Map<string, string>();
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

        if (!verifyIdentity(registration)) return new Response(null, { status: 422 });
        registrations.push(registration);

        return new Response(null, { status: 204 });
      }

      if (path !== reportsPath) return new Response(null, { status: 404 });

      if (!verifyEnvelope(payload)) return new Response(null, { status: 401 });
      const scripted = scriptedReportResponses.shift();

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

describe("telemetry seed end-to-end delivery and idempotency", () => {
  test("registers, signs, sends origin: seed Reports, skips already-seeded hours on rerun, and tracks idempotency per Installation ID", async () => {
    const root = tempDir();
    const stateDbPath = join(root, "state.sqlite");
    const usageDbPath = join(root, "usage.sqlite");
    createSeedFixture({ stateDbPath, usageDbPath });

    chmodSync(stateDbPath, 0o444);
    chmodSync(usageDbPath, 0o444);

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
      expect(server.registrations).toHaveLength(1);
      expect(server.received).toHaveLength(2);

      const firstId = first.installationId!;
      expect(firstId).toBe(server.registrations[0]!.installationId);

      for (const envelope of server.received) {
        expect(envelope.report.origin).toBe("seed");
        expect(envelope.report.installationId).toBe(firstId);
        expect(checkPlausible(envelope.report, { now: NOW_MS }).ok).toBe(true);
      }

      expect(server.received.map((e) => e.report.hour)).toEqual([
        "2026-12-07T10:00:00Z",
        "2026-12-08T14:00:00Z",
      ]);

      if (process.platform !== "win32") {
        expect(statSync(join(root, "telemetry", "identity.json")).mode & 0o777).toBe(0o600);
        expect(statSync(join(root, "telemetry", "seeded.json")).mode & 0o777).toBe(0o600);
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

      // Rotating the Installation ID allows seeding under the new Installation ID.
      await identityFiles(join(root, "telemetry"), () => NOW_MS).reset();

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
      expect(afterReset.installationId).not.toBe(firstId);
      expect(server.registrations).toHaveLength(2);
    } finally {
      chmodSync(stateDbPath, 0o644);
      chmodSync(usageDbPath, 0o644);
      await server.close();
    }
  }, 30_000);

  test("recovers from 401 not_registered and 429 retry, handles 409 conflicts, and fails fast on 403", async () => {
    const root = tempDir();
    createSeedFixture({
      stateDbPath: join(root, "state.sqlite"),
      usageDbPath: join(root, "usage.sqlite"),
    });

    const scripted = [
      Response.json({ code: "not_registered" }, { status: 401 }),
      new Response(null, { status: 429, headers: { "retry-after": "1" } }),
      // Hour 1 succeeds on next try (default 204), then Hour 2 hits 409 conflict.
      new Response(null, { status: 204 }),
      Response.json({ code: "report_conflict" }, { status: 409 }),
    ];

    const server = startFakeIngest(scripted);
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

    // Separate Host receiving 403 seed_forbidden fails fast on first report and names Installation ID.
    const forbiddenRoot = tempDir();
    createSeedFixture({
      stateDbPath: join(forbiddenRoot, "state.sqlite"),
      usageDbPath: join(forbiddenRoot, "usage.sqlite"),
    });

    const forbiddenServer = startFakeIngest([
      Response.json({ code: "seed_forbidden" }, { status: 403 }),
    ]);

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
      expect(res.error).toContain(res.installationId);
      // Stopped after first 403 rather than posting remaining reports (1 register + 1 report = 2).
      expect(forbiddenServer.requestCount()).toBe(2);
    } finally {
      await forbiddenServer.close();
    }
  }, 30_000);

  test("`polaris telemetry seed --since <date> --dry-run` works from src/main.ts", async () => {
    const root = tempDir();
    createSeedFixture({
      stateDbPath: join(root, "state.sqlite"),
      usageDbPath: join(root, "usage.sqlite"),
    });

    const env = { ...process.env };
    delete env.DO_NOT_TRACK;
    delete env.POLARIS_TELEMETRY;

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
  }, 20_000);
});
