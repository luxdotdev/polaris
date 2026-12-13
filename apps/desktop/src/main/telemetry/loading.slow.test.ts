import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Schema } from "effect";

const dir = mkdtempSync(join(tmpdir(), "polaris-client-telemetry-load-"));

afterAll(() => rmSync(dir, { recursive: true, force: true }));

const script = `
  const { createClientTelemetry } = await import("./src/main/telemetry/index.ts");
  const { createDesktopSenderIdentity } = await import("./src/main/telemetry/identity.ts");
  const { clientTelemetryBuild } = await import("./src/main/telemetry/consent.ts");

  const loaded = () => {
    const keys = Object.keys(require.cache);
    return {
      noble: keys.filter((k) => k.includes("@noble")).length,
      rollup: keys.some((k) => k.endsWith("/main/telemetry/rollup.ts")),
      sender: keys.some((k) => k.endsWith("/telemetry/src/send/delivery.ts")),
    };
  };

  const afterImports = loaded();
  let now = Date.parse("2026-12-01T12:10:00Z");
  let settings;
  let keychain;
  const dir = ${JSON.stringify(dir)};
  const telemetry = createClientTelemetry({
    dir,
    settings: () => settings,
    preexisting: true,
    env: {},
    build: clientTelemetryBuild("0.14.0", true),
    version: "0.14.0",
    identity: createDesktopSenderIdentity(dir, { read: async () => keychain, write: async (body) => { keychain = body; } }),
    environment: () => ({ os: "darwin", arch: "arm64", performanceClass: "high", harnesses: [] }),
    memoryMb: () => 300,
    refreshHz: () => 120,
    now: () => now,
    jitterMs: 0,
    delivery: { request: async () => new Response(null, { status: 204 }) },
  });

  await telemetry.status();
  await telemetry.lastReport();
  await telemetry.installationIds();
  now += 3_600_000;
  await telemetry.tick();
  const afterIdle = loaded();

  await telemetry.record({
    workspaceSwitchMs: [42], longFrames: [], longTasks: 0, features: [], milestones: [], hostCount: 1,
  });
  now += 3_600_000;
  await telemetry.tick();
  const afterHeldTick = loaded();
  const held = await telemetry.status();

  settings = { usageMetrics: true, crashReports: true, cpuProfiles: false, explicit: false,
    noticeDismissedAt: "2026-12-01T12:30:00Z" };
  telemetry.consentChanged();
  await telemetry.tick();
  const afterSend = loaded();
  const sent = await telemetry.status();
  telemetry.stop();

  console.log(JSON.stringify({ afterImports, afterIdle, afterHeldTick, afterSend,
    heldQueued: held.queuedReports, sentQueued: sent.queuedReports }));
`;

const Loaded = Schema.Struct({
  noble: Schema.Number,
  rollup: Schema.Boolean,
  sender: Schema.Boolean,
});

const Output = Schema.fromJsonString(
  Schema.Struct({
    afterImports: Loaded,
    afterIdle: Loaded,
    afterHeldTick: Loaded,
    afterSend: Loaded,
    heldQueued: Schema.Number,
    sentQueued: Schema.Number,
  })
);

test("@noble crypto loads only at the first send; the rollup only at the first batch", () => {
  const proc = Bun.spawnSync(["bun", "-e", script], {
    cwd: join(import.meta.dir, "../../.."),
    stderr: "pipe",
    stdout: "pipe",
  });

  expect(proc.stderr.toString()).toBe("");
  expect(proc.exitCode).toBe(0);
  const out = Schema.decodeUnknownSync(Output)(proc.stdout.toString().trim());

  expect(out.afterImports).toEqual({ noble: 0, rollup: false, sender: false });
  // Held, nothing recorded and no funnel due: the RPCs and the hourly tick load no crypto or rollup.
  expect(out.afterIdle).toEqual({ noble: 0, rollup: false, sender: true });
  expect(out.afterHeldTick).toEqual({ noble: 0, rollup: true, sender: true });
  expect(out.heldQueued).toBe(1);
  expect(out.afterSend.noble).toBeGreaterThan(0);
  expect(out.sentQueued).toBe(0);
  // A child Bun process; on a loaded CI runner it has taken over 5 s to start and import.
}, 30_000);
