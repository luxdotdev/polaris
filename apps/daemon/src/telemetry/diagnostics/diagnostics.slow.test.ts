import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  CommandId,
  DomainEvent,
  ReplyStats,
  SessionId,
  TurnId,
  TurnItem,
  DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
  PRODUCT_TELEMETRY_SETTING_KEY,
} from "@polaris/protocol";
import { resolveConsent, toUtcHour } from "@polaris/telemetry";
import { identityFiles } from "@polaris/telemetry/send";
import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { EventStore } from "../../store/EventStore.ts";
import { DaemonTelemetry, daemonTelemetryWithDiagnostics } from "../send/index.ts";
import { tempDir } from "../../platform/tempDir.testing.ts";
import { hostSettings } from "../../settings/index.ts";
import { parseProfile } from "../../traces/profiles/parser.ts";
import { makeSession, makeTurn } from "../rollup/rollup.testing.ts";
import {
  captureInspectorCpuProfile,
  createDaemonDiagnostics,
  DaemonDiagnostics,
  daemonDiagnosticsLayer,
  installProcessCrashHooks,
  scrubCpuProfile,
  type ProfileBreachResult,
} from "./index.ts";
import {
  START,
  HOUR_MS,
  DAY_MS,
  VERSION,
  STABLE_BUILD,
  NIGHTLY_BUILD,
  DISMISSED,
  DISABLED_CRASHES,
  sampleRawProfile,
  fakeServer,
} from "./diagnostics.testing.ts";

test("Daemon crash reports hold until notice dismissal, send C2-signed scrubbed payloads, and purge on opt-out", async () => {
  const telemetryDir = join(tempDir(), "telemetry");
  const server = fakeServer();
  let now = START;

  const diag = createDaemonDiagnostics(
    {
      telemetryDir,
      version: VERSION,
      channel: STABLE_BUILD.channel,
      performanceClass: "low",
      now: () => now,
      request: server.request,
      registrationUrl: server.registrationUrl,
      crashUrl: server.crashUrl,
      profileUrl: server.profileUrl,
    },
    resolveConsent(DEFAULT_PRODUCT_TELEMETRY_SETTINGS, {}, STABLE_BUILD)
  );

  const emitter = new EventEmitter();
  const detach = installProcessCrashHooks(diag, emitter);

  try {
    const err = new Error("secret /Users/alice/private.txt token=xyz");
    err.stack = [
      "Error: secret /Users/alice/private.txt token=xyz",
      `    at boom (${new URL("../../engine/session.ts", import.meta.url).href}:123:4)`,
      "    at secretFn (/Users/alice/private-app/main.ts:1:1)",
    ].join("\n");

    emitter.emit("uncaughtExceptionMonitor", err, "uncaughtException");
    diag.recordNativeSignal();
    expect(diag.pendingCrashCount()).toBe(2);

    // Held: zero network calls.
    expect(await diag.flushCrashes()).toBe(0);
    expect(server.attempts).toEqual([]);

    // Release hold: registers and uploads both signed CrashReports.
    diag.updateConsent(resolveConsent(DISMISSED, {}, STABLE_BUILD));
    expect(await diag.flushCrashes()).toBe(2);
    expect(diag.pendingCrashCount()).toBe(0);
    expect(server.registered.size).toBe(1);
    expect(server.crashes).toHaveLength(2);

    const wire = JSON.stringify(server.crashes);

    expect(wire).not.toContain("alice");
    expect(wire).not.toContain("token=xyz");
    expect(wire).not.toContain("private.txt");
    expect(server.crashes[0]?.report).toMatchObject({
      tag: "crash-uncaught",
      processKind: "daemon",
      appVersion: VERSION,
      performanceClass: "low",
      frames: [
        { package: "external", file: "unknown", line: 0, column: 0, fn: "unknown" },
        { package: "external", file: "unknown", line: 0, column: 0, fn: "unknown" },
      ],
    });
    expect(server.crashes[1]?.report).toMatchObject({
      tag: "crash-native-signal",
      frames: [],
    });

    // Opt-out purges disk queue immediately.
    now += 60_000;
    diag.recordCrash("unhandledRejection", "at apps/daemon/src/main.ts:5:1");
    expect(diag.pendingCrashCount()).toBe(1);
    expect(existsSync(join(telemetryDir, "crashes.json"))).toBe(true);

    diag.updateConsent(resolveConsent(DISABLED_CRASHES, {}, STABLE_BUILD));
    expect(diag.pendingCrashCount()).toBe(0);
    expect(existsSync(join(telemetryDir, "crashes.json"))).toBe(false);
    expect(diag.recordCrash("uncaughtException", "at apps/daemon/src/main.ts:6:1")).toBe(false);
    expect(await diag.flushCrashes()).toBe(0);
    expect(server.attempts).toHaveLength(3);
  } finally {
    detach();
    diag.stop();
    await server.close();
  }
}, 60_000);

test("Daemon CPU Profiles: never captured when tier off or held, scrubbed and uploaded to presigned R2 once per UTC day", async () => {
  const telemetryDir = join(tempDir(), "telemetry");
  let now = START;
  const server = fakeServer({ getNow: () => now });
  let captures = 0;

  const captureProfile = async () => {
    captures += 1;

    return sampleRawProfile("alice-daemon");
  };

  // Stable default: cpuProfiles is OFF.
  const stableDiag = createDaemonDiagnostics(
    {
      telemetryDir,
      version: VERSION,
      channel: STABLE_BUILD.channel,
      now: () => now,
      registrationUrl: server.registrationUrl,
      crashUrl: server.crashUrl,
      profileUrl: server.profileUrl,
      captureProfile,
    },
    resolveConsent(DISMISSED, {}, STABLE_BUILD)
  );

  try {
    expect(
      await stableDiag.reportBudgetBreach({ metric: "turn-latency", observedMs: 12_000 })
    ).toEqual({ status: "skipped", reason: "tier-off" });
    expect(captures).toBe(0);
    expect(server.profileReqs).toHaveLength(0);

    // Nightly with notice still pending (held): still never captures.
    stableDiag.updateConsent(resolveConsent(DEFAULT_PRODUCT_TELEMETRY_SETTINGS, {}, NIGHTLY_BUILD));
    expect(
      await stableDiag.reportBudgetBreach({ metric: "turn-latency", observedMs: 12_000 })
    ).toEqual({ status: "skipped", reason: "not-sending" });
    expect(captures).toBe(0);

    // Nightly with notice dismissed: within budget does not capture.
    stableDiag.updateConsent(resolveConsent(DISMISSED, {}, NIGHTLY_BUILD));
    expect(
      await stableDiag.reportBudgetBreach({ metric: "turn-latency", observedMs: 2_000 })
    ).toEqual({ status: "skipped", reason: "within-budget" });
    expect(captures).toBe(0);

    // Over budget: captures, scrubs, gzips, signs, POSTs /profiles, PUTs R2.
    const uploaded = await stableDiag.reportBudgetBreach({
      metric: "turn-latency",
      observedMs: 8_500,
    });

    expect(uploaded.status).toBe("uploaded");

    if (uploaded.status !== "uploaded") throw new Error("expected uploaded");
    expect(captures).toBe(1);
    expect(server.profileReqs).toHaveLength(1);
    expect(server.uploadedBlobs).toHaveLength(1);

    const blob = server.uploadedBlobs[0]!;

    expect(blob.gunzippedText).not.toContain("alice-daemon");
    expect(blob.gunzippedText).not.toContain("private-project");
    expect(blob.gunzippedText).not.toContain("privatePlugin");
    expect(blob.gunzippedText).toContain("(external)");
    expect(blob.gunzippedText).not.toContain("accumulator.ts");
    expect(parseProfile(blob.gunzippedText, "/unused").durationMs).toBe(50);

    now += DAY_MS;
    expect(
      await stableDiag.reportBudgetBreach({ metric: "turn-latency", observedMs: 9_000 })
    ).toEqual({
      status: "skipped",
      reason: "pending-report",
    });
    now -= DAY_MS;

    // The pointer waits for its own hour to be over, and is gone once a Report has it.
    expect(stableDiag.peekUploadedProfile(now)).toBeNull();
    expect(stableDiag.peekUploadedProfile(now + HOUR_MS)).toEqual({
      id: uploaded.profileId,
      hour: toUtcHour(now),
    });
    stableDiag.profileQueued(uploaded.profileId);
    expect(stableDiag.peekUploadedProfile(now + HOUR_MS)).toBeNull();

    // Second breach on same UTC day (even after restart) is blocked by daily cap.
    const restarted = createDaemonDiagnostics(
      {
        telemetryDir,
        version: "0.15.0-nightly.20261209",
        channel: NIGHTLY_BUILD.channel,
        now: () => now,
        registrationUrl: server.registrationUrl,
        crashUrl: server.crashUrl,
        profileUrl: server.profileUrl,
        captureProfile,
      },
      resolveConsent(DISMISSED, {}, NIGHTLY_BUILD)
    );

    expect(
      await restarted.reportBudgetBreach({ metric: "turn-latency", observedMs: 9_000 })
    ).toEqual({ status: "skipped", reason: "daily-cap" });
    expect(captures).toBe(1);

    // Next UTC day allows one new capture.
    now += DAY_MS;

    const nextDay = await restarted.reportBudgetBreach({
      metric: "turn-latency",
      observedMs: 9_000,
    });

    expect(nextDay.status).toBe("uploaded");
    expect(captures).toBe(2);
    expect(server.uploadedBlobs).toHaveLength(2);
  } finally {
    stableDiag.stop();
    await server.close();
  }
}, 60_000);

test("Daemon does not expose cpuProfileId when the R2 PUT fails", async () => {
  const telemetryDir = join(tempDir(), "telemetry");
  const server = fakeServer({ putStatus: 500 });

  const diag = createDaemonDiagnostics(
    {
      telemetryDir,
      version: "0.15.0-nightly.20261209",
      channel: NIGHTLY_BUILD.channel,
      now: () => START,
      request: server.request,
      registrationUrl: server.registrationUrl,
      crashUrl: server.crashUrl,
      profileUrl: server.profileUrl,
      captureProfile: async () => sampleRawProfile(),
    },
    resolveConsent(DISMISSED, {}, NIGHTLY_BUILD)
  );

  try {
    expect(await diag.reportBudgetBreach({ metric: "turn-latency", observedMs: 9_000 })).toEqual({
      status: "skipped",
      reason: "upload-failed",
    });
    expect(server.validPuts).toHaveLength(1);
    expect(diag.peekUploadedProfile(START + HOUR_MS)).toBeNull();
  } finally {
    diag.stop();
    await server.close();
  }
}, 60_000);

test("live node:inspector capture scrubs home and repo paths and parses with Traces parser", async () => {
  const controller = new AbortController();
  const raw = await captureInspectorCpuProfile(30, controller.signal);

  if (raw === null) throw new Error("expected live inspector capture");

  const scrubbed = scrubCpuProfile(raw);

  if (scrubbed === null) throw new Error("expected live profile to scrub cleanly");

  const json = JSON.stringify(scrubbed);

  expect(json).not.toContain(homedir());
  expect(json).not.toContain(process.cwd());
  expect(parseProfile(json, "/unused").durationMs).toBeGreaterThanOrEqual(0);
}, 60_000);

test("Daemon re-registers on 401 not_registered and aborts in-flight CPU Profile capture on tier opt-out", async () => {
  const telemetryDir = join(tempDir(), "telemetry");
  const server = fakeServer();
  let now = START;
  let captureAborted = false;
  let releaseCapture: (() => void) | undefined;
  let captureStarted: (() => void) | undefined;

  const started = new Promise<void>((resolve) => {
    captureStarted = resolve;
  });

  const diag = createDaemonDiagnostics(
    {
      telemetryDir,
      version: "0.15.0-nightly.20261209",
      channel: NIGHTLY_BUILD.channel,
      now: () => now,
      registrationUrl: server.registrationUrl,
      crashUrl: server.crashUrl,
      profileUrl: server.profileUrl,
      captureProfile: (_ms, signal) =>
        new Promise((resolve) => {
          captureStarted?.();
          signal.addEventListener(
            "abort",
            () => {
              captureAborted = true;
              resolve(null);
            },
            { once: true }
          );
          releaseCapture = () => resolve(sampleRawProfile());
        }),
    },
    resolveConsent(DISMISSED, {}, NIGHTLY_BUILD)
  );

  try {
    // First crash registers; then server forgets registration and returns 401 not_registered.
    diag.recordCrash("uncaughtException", "at apps/daemon/src/main.ts:1:1");
    expect(await diag.flushCrashes()).toBe(1);
    expect(server.crashes).toHaveLength(1);

    server.registered.clear();
    now += 60_000;
    diag.recordCrash("unhandledRejection", "at apps/daemon/src/main.ts:2:1");
    expect(await diag.flushCrashes()).toBe(0);
    expect(diag.pendingCrashCount()).toBe(1);

    // Next flush after backoff re-registers and delivers the queued crash.
    now += 2 * 60 * 60 * 1_000;
    expect(await diag.flushCrashes()).toBe(1);
    expect(server.crashes).toHaveLength(2);

    // Mid-capture consent withdrawal aborts profiling and never contacts /profiles or R2.
    const pending = diag.reportBudgetBreach({ metric: "turn-latency", observedMs: 9_000 });

    await started;
    diag.updateConsent(
      resolveConsent({ ...DISMISSED, explicit: true, cpuProfiles: false }, {}, NIGHTLY_BUILD)
    );
    releaseCapture?.();
    expect(await pending).toEqual({ status: "skipped", reason: "aborted" });
    expect(captureAborted).toBe(true);
    expect(server.profileReqs).toHaveLength(0);
    expect(server.uploadedBlobs).toHaveLength(0);
  } finally {
    diag.stop();
    await server.close();
  }
}, 60_000);

test.each(["crash", "profile"] as const)(
  "a Diagnostics-only install registers with the shared raised proof to send a %s",
  async (kind) => {
    const server = fakeServer({ minRegistrationBits: 18 });
    const telemetryDir = join(tempDir(), "telemetry");
    const identity = identityFiles(telemetryDir, () => START);
    const { installationId } = await identity.getOrCreate();
    identity.registration?.saveRegistration(
      { installationId, pow: { nonce: 1, difficultyBits: 18 } },
      START
    );

    const diag = createDaemonDiagnostics(
      {
        telemetryDir,
        version: VERSION,
        channel: STABLE_BUILD.channel,
        now: () => START,
        registrationUrl: server.registrationUrl,
        crashUrl: server.crashUrl,
        profileUrl: server.profileUrl,
        captureProfile: async () => sampleRawProfile(),
      },
      resolveConsent(
        { ...DISMISSED, explicit: true, usageMetrics: false, cpuProfiles: true },
        {},
        STABLE_BUILD
      )
    );

    try {
      if (kind === "crash") {
        diag.recordCrash("uncaughtException", "at apps/daemon/src/main.ts:1:1");
        expect(await diag.flushCrashes()).toBe(1);
        expect(server.crashes).toHaveLength(1);
      } else {
        const breach = { metric: "turn-latency", observedMs: 9_000 } as const;
        expect((await diag.reportBudgetBreach(breach)).status).toBe("uploaded");
        expect(server.uploadedBlobs).toHaveLength(1);
      }
    } finally {
      diag.stop();
      await server.close();
    }
  },
  60_000
);

test("a pointer too old for the Report queue is dropped, so it can't block the next CPU Profile", async () => {
  const server = fakeServer();
  let now = START;

  const diag = createDaemonDiagnostics(
    {
      telemetryDir: join(tempDir(), "telemetry"),
      version: VERSION,
      channel: NIGHTLY_BUILD.channel,
      now: () => now,
      registrationUrl: server.registrationUrl,
      profileUrl: server.profileUrl,
      captureProfile: async () => {
        // Only the budget gate matters after the first upload.
        return now === START ? sampleRawProfile() : null;
      },
    },
    resolveConsent(DISMISSED, {}, NIGHTLY_BUILD)
  );

  const breach = { metric: "turn-latency", observedMs: 9_000 } as const;

  try {
    expect((await diag.reportBudgetBreach(breach)).status).toBe("uploaded");
    now += 8 * DAY_MS;
    expect(diag.peekUploadedProfile(now)).toBeNull();
    expect(await diag.reportBudgetBreach(breach)).toEqual({
      status: "skipped",
      reason: "capture-empty",
    });
  } finally {
    diag.stop();
    await server.close();
  }
}, 60_000);

function raisePolarisCrash(): Error {
  return new Error(`secret user path ${homedir()}/private-repo/.env token=sk_secret`);
}

test("wired DaemonDiagnostics layer delivers a real Polaris crash to /crashes and sends nothing when disabled or POLARIS_TELEMETRY=no", async () => {
  const server = fakeServer();

  const runScenario = async (scenario: {
    readonly crashReports: boolean;
    readonly env: { readonly POLARIS_TELEMETRY?: string; readonly DO_NOT_TRACK?: string };
  }) => {
    const root = tempDir();
    const settingsPath = join(root, "host-settings.json");

    hostSettings(settingsPath).set(PRODUCT_TELEMETRY_SETTING_KEY, {
      ...DISMISSED,
      explicit: true,
      usageMetrics: true,
      crashReports: scenario.crashReports,
      cpuProfiles: false,
    });

    const emitter = new EventEmitter();

    const layer = daemonDiagnosticsLayer({
      telemetryDir: join(root, "telemetry"),
      settingsPath,
      env: scenario.env,
      build: STABLE_BUILD,
      version: VERSION,
      request: server.request,
      registrationUrl: server.registrationUrl,
      crashUrl: server.crashUrl,
      profileUrl: server.profileUrl,
      processTarget: emitter,
    });

    return Effect.runPromise(
      Effect.gen(function* () {
        yield* TestClock.setTime(START);

        return yield* Effect.gen(function* () {
          const diagnostics = yield* DaemonDiagnostics;

          emitter.emit("uncaughtExceptionMonitor", raisePolarisCrash(), "uncaughtException");

          return yield* Effect.promise(() => diagnostics.flushCrashes());
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.provide(TestClock.layer()))
    );
  };

  try {
    expect(await runScenario({ crashReports: false, env: {} })).toBe(0);
    expect(server.attempts).toEqual([]);

    expect(await runScenario({ crashReports: true, env: { POLARIS_TELEMETRY: "no" } })).toBe(0);
    expect(server.attempts).toEqual([]);

    expect(await runScenario({ crashReports: true, env: {} })).toBe(1);
    expect(server.crashes).toHaveLength(1);
    const received = server.crashes[0]!;
    const wire = JSON.stringify(received);

    expect(wire).not.toContain(homedir());
    expect(wire).not.toContain("private-repo");
    expect(wire).not.toContain("sk_secret");
    expect(received.report.tag).toBe("crash-uncaught");
    expect(received.report.processKind).toBe("daemon");
    expect(received.report.frames.length).toBeGreaterThan(0);
    expect(received.report.frames.every((frame) => frame.package === "external")).toBe(true);
  } finally {
    await server.close();
  }
}, 60_000);

const measuredReply = (store: EventStore["Service"], key: string, latencyMs: number) => {
  const sessionId = SessionId.make(`diagnostic-${key}`);
  const turnId = TurnId.make(key);

  return store.commit({
    commandId: CommandId.make(key),
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.SessionCreated.make({ session: makeSession(sessionId) }),
        DomainEvent.cases.TurnStarted.make({ turn: makeTurn(sessionId, turnId) }),
        DomainEvent.cases.TurnItemCompleted.make({
          sessionId,
          turnId,
          subagentId: null,
          item: TurnItem.cases.AssistantMessage.make({
            id: key,
            text: "reply never goes to Diagnostics",
            stats: new ReplyStats({ outputTokens: 5, latencyMs, durationMs: 100 }),
          }),
        }),
      ]),
  });
};

test("a live Turn latency breach uploads a scrubbed profile and the one hourly sender attaches it once without Usage Metrics", async () => {
  let now = START;
  const fake = fakeServer({ getNow: () => now });
  const root = tempDir();
  const profilePath = join(root, "profile-day");
  const settingsPath = join(root, "settings.json");

  hostSettings(settingsPath).set(PRODUCT_TELEMETRY_SETTING_KEY, {
    ...DISABLED_CRASHES,
    usageMetrics: false,
    cpuProfiles: true,
  });

  const subscribed = Promise.withResolvers<void>();
  const observed = Promise.withResolvers<{ observedMs: number; result: ProfileBreachResult }>();
  const firstTick = Promise.withResolvers<void>();
  const secondTick = Promise.withResolvers<void>();
  let ticks = 0;

  const layer = daemonTelemetryWithDiagnostics(
    {
      queuePath: join(root, "reports.json"),
      settingsPath,
      env: {},
      build: STABLE_BUILD,
      version: VERSION,
      jitterMs: 0,
      onTickComplete: () => {
        ticks++;

        if (ticks === 1) firstTick.resolve();

        if (ticks === 2) secondTick.resolve();
      },
      reportUrl: fake.reportUrl,
      registrationUrl: fake.registrationUrl,
    },
    {
      profileUrl: fake.profileUrl,
      captureProfile: async () => sampleRawProfile("profile-must-not-leak"),
      budgetObservation: {
        subscribed: subscribed.resolve,
        completed: (observedMs, result) => observed.resolve({ observedMs, result }),
      },
    }
  ).pipe(Layer.provideMerge(EventStore.layerSqlite(":memory:")));

  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        yield* TestClock.setTime(now);
        yield* Effect.gen(function* () {
          const store = yield* EventStore;

          yield* Effect.promise(() => subscribed.promise);
          yield* measuredReply(store, "fast", 100);
          yield* measuredReply(store, "slow", 8_000);

          const observation = yield* Effect.promise(() => observed.promise);

          expect(fake.uploadedBlobs).toHaveLength(1);

          const profileId = fake.profileReqs[0]?.profileId;

          if (profileId === undefined) throw new Error("Missing profile upload request");
          expect(observation).toEqual({
            observedMs: 8000,
            result: { status: "uploaded", profileId },
          });
          expect(readFileSync(profilePath, "utf8")).toContain(profileId);
          expect(fake.uploadedBlobs[0]?.gunzippedText).not.toContain("profile-must-not-leak");
          expect(fake.uploadedBlobs[0]?.gunzippedText).toContain("(external)");
          expect(fake.reports).toHaveLength(0);

          now += 60 * 60_000;
          yield* TestClock.setTime(now);
          yield* Effect.promise(() => firstTick.promise);
          expect(fake.reports).toHaveLength(1);
          expect(readFileSync(profilePath, "utf8")).not.toContain(fake.profileReqs[0]!.profileId);
          expect(fake.reports[0]?.report).toMatchObject({
            kind: "hourly",
            usage: [],
            histograms: {},
            cpuProfileId: fake.profileReqs[0]?.profileId,
            installationId: fake.profileReqs[0]?.identity.installationId,
          });
          now += 60 * 60_000;
          yield* TestClock.setTime(now);
          yield* Effect.promise(() => secondTick.promise);

          const telemetry = yield* DaemonTelemetry;

          expect((yield* telemetry.status).queuedReports).toBe(0);
          expect(fake.reports).toHaveLength(1);
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.provide(TestClock.layer()))
    );
  } finally {
    await fake.close();
  }
}, 60_000);
