import { expect, test } from "bun:test";
import { DEFAULT_PRODUCT_TELEMETRY_SETTINGS } from "@polaris/protocol";
import { CrashReport } from "@polaris/telemetry";
import { Schema } from "effect";
import {
  crashReportFromEntry,
  DEFAULT_DESKTOP_PROFILE_BUDGETS,
  desktopTelemetryBuild,
  EXTERNAL_CRASH_FRAME,
  isDesktopBudgetExceeded,
  resolveDesktopTelemetryConsent,
  scrubDesktopCpuProfile,
} from "./index.ts";

const decodeCrash = Schema.decodeUnknownSync(CrashReport, { onExcessProperty: "error" });

const NOW = Date.parse("2026-12-09T15:20:00Z");

const SECRET_HOME = "/Users/bob.private";

test("desktopTelemetryBuild locks dev and unpackaged builds off, and follows Channel defaults", () => {
  const dismissed = {
    ...DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
    noticeDismissedAt: new Date(NOW).toISOString(),
  };

  const devConsent = resolveDesktopTelemetryConsent(
    dismissed,
    {},
    desktopTelemetryBuild({ version: "0.14.0", isPackaged: true, dev: true })
  );

  expect(devConsent.state).toBe("off");
  expect(devConsent.lockedOff).toBe(true);
  expect(devConsent.tiers).toEqual({
    usageMetrics: false,
    crashReports: false,
    cpuProfiles: false,
  });

  const stableConsent = resolveDesktopTelemetryConsent(
    dismissed,
    {},
    desktopTelemetryBuild({ version: "0.14.0", channel: "stable", isPackaged: true, dev: false })
  );

  expect(stableConsent.state).toBe("sending");
  expect(stableConsent.tiers).toEqual({
    usageMetrics: true,
    crashReports: true,
    cpuProfiles: false,
  });

  const nightlyConsent = resolveDesktopTelemetryConsent(
    dismissed,
    {},
    desktopTelemetryBuild({ version: "0.15.0-nightly.20261209", isPackaged: true, dev: false })
  );

  expect(nightlyConsent.state).toBe("sending");
  expect(nightlyConsent.tiers).toEqual({
    usageMetrics: true,
    crashReports: true,
    cpuProfiles: true,
  });

  const dnt = resolveDesktopTelemetryConsent(
    dismissed,
    { DO_NOT_TRACK: "1" },
    desktopTelemetryBuild({ version: "0.15.0-nightly.20261209", isPackaged: true, dev: false })
  );

  expect(dnt.state).toBe("off");
  expect(dnt.reason).toBe("do-not-track");

  const envNo = resolveDesktopTelemetryConsent(
    dismissed,
    { POLARIS_TELEMETRY: "no" },
    desktopTelemetryBuild({ version: "0.15.0-nightly.20261209", isPackaged: true, dev: false })
  );

  expect(envNo.state).toBe("off");
  expect(envNo.reason).toBe("env-disabled");
  expect(envNo.lockedOff).toBe(true);
});

test("crashReportFromEntry maps Desktop renderer, preload and native crashes without leaking messages or home paths", () => {
  const meta = {
    appVersion: "0.14.0",
    channel: "stable" as const,
    performanceClass: "high" as const,
    nowMs: NOW,
  };

  const boundary = crashReportFromEntry(
    {
      process: "renderer",
      kind: "boundary",
      pane: "review",
      message: `Cannot read ${SECRET_HOME}/secret/auth.ts token=secret123`,
      stack: [
        `TypeError: Cannot read ${SECRET_HOME}/secret/auth.ts token=secret123`,
        `    at ReviewPane (app://polaris/assets/Review-abc.js?bust=1:45:12)`,
        `    at runMain (/Applications/Polaris.app/Contents/Resources/app.asar/out/main/index.js:120:4)`,
        `    at leakedFn (${SECRET_HOME}/user-workspace/app.ts:9:3)`,
      ].join("\n"),
    },
    meta
  );

  if (boundary === null) throw new Error("expected CrashReport");
  const decoded = decodeCrash(boundary);
  const wire = JSON.stringify(decoded);

  expect(wire).not.toContain("bob.private");
  expect(wire).not.toContain("secret123");
  expect(wire).not.toContain("user-workspace");
  expect(wire).not.toContain("leakedFn");
  expect(decoded).toMatchObject({
    tag: "crash-uncaught",
    processKind: "client",
    appVersion: "0.14.0",
    performanceClass: "high",
    hour: "2026-12-09T15:00:00Z",
    frames: [
      {
        package: "@polaris/desktop",
        file: "assets/Review-abc.js",
        line: 45,
        column: 12,
        fn: "ReviewPane",
      },
      {
        package: "@polaris/desktop",
        file: "out/main/index.js",
        line: 120,
        column: 4,
        fn: "runMain",
      },
      EXTERNAL_CRASH_FRAME,
    ],
  });

  // Native renderer crash signal: tag only, empty frames, no minidumps.
  const nativeSignal = crashReportFromEntry(
    {
      process: "main",
      kind: "render-process-gone",
      message: "The renderer process ended: oom",
      detail: { reason: "oom", exitCode: -536_870_904 },
    },
    meta
  );

  expect(nativeSignal).toMatchObject({
    tag: "crash-native-signal",
    processKind: "client",
    frames: [],
  });

  // Clean exit and non-crash signals are ignored.
  expect(
    crashReportFromEntry(
      {
        process: "main",
        kind: "render-process-gone",
        message: "The renderer process ended: clean-exit",
        detail: { reason: "clean-exit", exitCode: 0 },
      },
      meta
    )
  ).toBeNull();
  expect(
    crashReportFromEntry({ process: "main", kind: "console-error", message: "noisy" }, meta)
  ).toBeNull();
  expect(
    crashReportFromEntry({ process: "main", kind: "unresponsive", message: "hung" }, meta)
  ).toBeNull();

  // C4 tightened AppVersion: dev, rc and build-metadata versions are rejected.
  for (const rejected of ["0.14.0-dev.1.abc", "0.14.0-rc.1", "0.14.0+build"]) {
    expect(
      crashReportFromEntry(
        { process: "renderer", kind: "error", message: "boom", stack: "at app://polaris/a.js:1:1" },
        { ...meta, appVersion: rejected }
      )
    ).toBeNull();
  }
});

test("scrubDesktopCpuProfile removes home paths, external names and deoptReason", () => {
  const scrubbed = scrubDesktopCpuProfile({
    startTime: 10,
    endTime: 50,
    samples: [2, 3],
    timeDeltas: [20, 20],
    nodes: [
      {
        id: 1,
        callFrame: {
          functionName: "(root)",
          scriptId: "0",
          url: "",
          lineNumber: -1,
          columnNumber: -1,
        },
        children: [2, 3],
      },
      {
        id: 2,
        callFrame: {
          functionName: "switchWorkspace",
          scriptId: "9",
          url: `/Applications/Polaris.app/Contents/Resources/app/out/main/index.js`,
          lineNumber: 310,
          columnNumber: 5,
        },
        deoptReason: `secret ${SECRET_HOME}`,
      },
      {
        id: 3,
        callFrame: {
          functionName: "secretHook",
          scriptId: "10",
          url: `${SECRET_HOME}/my-plugin/index.js`,
          lineNumber: 1,
          columnNumber: 1,
        },
      },
    ],
  });

  if (scrubbed === null) throw new Error("expected scrubbed desktop profile");
  const json = JSON.stringify(scrubbed);

  expect(json).not.toContain("bob.private");
  expect(json).not.toContain("secretHook");
  expect(json).not.toContain("deoptReason");
  expect(scrubbed.nodes[1]?.callFrame.url).toBe("@polaris/desktop/out/main/index.js");
  expect(scrubbed.nodes[2]?.callFrame.functionName).toBe("(external)");
});

test("isDesktopBudgetExceeded enforces workspace-switch, frame-budget and turn-latency thresholds", () => {
  expect(
    isDesktopBudgetExceeded(
      { metric: "workspace-switch", observedMs: 100 },
      DEFAULT_DESKTOP_PROFILE_BUDGETS
    )
  ).toBe(false);
  expect(
    isDesktopBudgetExceeded(
      { metric: "workspace-switch", observedMs: 140 },
      DEFAULT_DESKTOP_PROFILE_BUDGETS
    )
  ).toBe(true);
  expect(
    isDesktopBudgetExceeded(
      { metric: "frame-budget", observedMs: 8.3 },
      DEFAULT_DESKTOP_PROFILE_BUDGETS
    )
  ).toBe(false);
  expect(
    isDesktopBudgetExceeded(
      { metric: "frame-budget", observedMs: 25 },
      DEFAULT_DESKTOP_PROFILE_BUDGETS
    )
  ).toBe(true);
  expect(
    isDesktopBudgetExceeded(
      { metric: "turn-latency", observedMs: 6_000 },
      DEFAULT_DESKTOP_PROFILE_BUDGETS
    )
  ).toBe(true);
});
