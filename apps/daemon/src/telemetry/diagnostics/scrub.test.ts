import { expect, test } from "bun:test";
import { CrashReport } from "@polaris/telemetry";
import { Schema } from "effect";
import { parseProfile } from "../../traces/profiles/parser.ts";
import { DEFAULT_PROFILE_BUDGETS, isBudgetExceeded } from "./profileBudget.ts";
import { scrubCpuProfile } from "./profileScrub.ts";
import {
  buildCrashReport,
  EXTERNAL_CRASH_FRAME,
  mapLocationToPackage,
  MAX_CRASH_FRAMES,
  scrubStack,
} from "./scrub.ts";

const decodeCrash = Schema.decodeUnknownSync(CrashReport, { onExcessProperty: "error" });

const SECRET_HOME = "/Users/alice.secret";

const SECRET_MESSAGE =
  "Failed opening /Users/alice.secret/private-repo/.env with token=sk_live_999";

test("scrubStack strips error messages, home paths, query strings, traversal and external details", () => {
  const stack = [
    `Error: ${SECRET_MESSAGE}`,
    `Caused by: alice@private.example.com secret line`,
    `    at async Object.restart (/Users/alice.secret/code/polaris/apps/daemon/src/engine/session.ts:200:10)`,
    `    at new SessionManager (file:///Users/alice.secret/apps/private/polaris/packages/client/src/connection.ts?token=abc#frag:42:7)`,
    `    at handleEvent (C:\\Users\\alice.secret\\work\\polaris\\packages\\protocol\\src\\events.ts:15:3)`,
    `    at /Users/alice.secret/code/polaris/node_modules/@polaris/telemetry/src/crash.ts:88:2`,
    `    at /Users/alice.secret/code/polaris/node_modules/effect/dist/esm/Effect.js:500:12`,
    `    at Object.userSecretFn (/Users/alice.secret/my-secret-project/src/billing.ts:99:4)`,
    `    at traversal (/Users/alice.secret/code/polaris/apps/daemon/src/../../etc/passwd:1:1)`,
    `    at Module._compile (node:internal/modules/cjs/loader:1356:14)`,
    `    at eval (https://private.internal.corp/secret.js:1:2)`,
    `    at Object.["/Users/alice.secret/key"] (/Applications/Polaris.app/Contents/Resources/app.asar/out/main/index.js:12:4)`,
    `    at /$bunfs/root/apps/daemon/src/main.ts:77:5`,
    `    at /$bunfs/root/chunk-abc123.js:1:900`,
    `    at render (app://polaris/assets/index-123.js?v=1:9:2)`,
  ].join("\n");

  const report = buildCrashReport({
    tag: "crash-uncaught",
    stack,
    processKind: "daemon",
    appVersion: "0.14.0",
    channel: "stable",
    performanceClass: "mid",
    nowMs: Date.parse("2026-12-09T14:32:10Z"),
  });

  if (report === null) throw new Error("expected valid CrashReport");
  const validated = decodeCrash(report);
  const serialized = JSON.stringify(validated);

  expect(serialized).not.toContain("alice");
  expect(serialized).not.toContain("sk_live_999");
  expect(serialized).not.toContain("private-repo");
  expect(serialized).not.toContain("billing");
  expect(serialized).not.toContain("passwd");
  expect(serialized).not.toContain("token=abc");
  expect(serialized).not.toContain("private.internal.corp");
  expect(serialized).not.toContain("userSecretFn");

  expect(validated.hour).toBe("2026-12-09T14:00:00Z");
  expect(validated.frames).toEqual([
    {
      package: "@polaris/daemon",
      file: "src/engine/session.ts",
      line: 200,
      column: 10,
      fn: "Object.restart",
    },
    {
      package: "@polaris/client",
      file: "src/connection.ts",
      line: 42,
      column: 7,
      fn: "SessionManager",
    },
    {
      package: "@polaris/protocol",
      file: "src/events.ts",
      line: 15,
      column: 3,
      fn: "handleEvent",
    },
    {
      package: "@polaris/telemetry",
      file: "src/crash.ts",
      line: 88,
      column: 2,
      fn: "<anonymous>",
    },
    EXTERNAL_CRASH_FRAME,
    EXTERNAL_CRASH_FRAME,
    EXTERNAL_CRASH_FRAME,
    EXTERNAL_CRASH_FRAME,
    EXTERNAL_CRASH_FRAME,
    {
      package: "@polaris/desktop",
      file: "out/main/index.js",
      line: 12,
      column: 4,
      fn: "<anonymous>",
    },
    {
      package: "@polaris/daemon",
      file: "src/main.ts",
      line: 77,
      column: 5,
      fn: "<anonymous>",
    },
    {
      package: "@polaris/daemon",
      file: "chunk-abc123.js",
      line: 1,
      column: 900,
      fn: "<anonymous>",
    },
    {
      package: "@polaris/desktop",
      file: "assets/index-123.js",
      line: 9,
      column: 2,
      fn: "render",
    },
  ]);
});

test("scrubStack parses JSC/Bun @ frames and caps frames at 64", () => {
  const lines = [
    `async dispatch@${SECRET_HOME}/polaris/apps/daemon/src/engine/Engine.ts:10:4`,
    `@[native code]`,
    `secretUserFn@${SECRET_HOME}/other-repo/secret.ts:4:2`,
    ...Array.from({ length: 80 }, (_, i) => `step${i}@apps/daemon/src/engine/step.ts:${i + 1}:1`),
  ].join("\n");

  const frames = scrubStack(lines);

  expect(frames).toHaveLength(MAX_CRASH_FRAMES);
  expect(frames[0]).toEqual({
    package: "@polaris/daemon",
    file: "src/engine/Engine.ts",
    line: 10,
    column: 4,
    fn: "dispatch",
  });
  expect(frames[1]).toEqual(EXTERNAL_CRASH_FRAME);
  expect(frames[2]).toEqual(EXTERNAL_CRASH_FRAME);
  expect(JSON.stringify(frames)).not.toContain("alice");
  expect(JSON.stringify(frames)).not.toContain("secretUserFn");
});

test("mapLocationToPackage rejects unknown packages and non-release C4 AppVersions return null", () => {
  expect(mapLocationToPackage("/Users/alice/polaris/extensions/raycast/src/index.ts")).toBeNull();
  expect(mapLocationToPackage("bun:sqlite")).toBeNull();
  expect(mapLocationToPackage("node:fs")).toBeNull();

  for (const rejected of [
    "not-a-semver",
    "0.14.0-dev.1.deadbeef",
    "0.14.0-rc.1",
    "0.14.0+build123",
  ]) {
    expect(
      buildCrashReport({
        tag: "crash-uncaught",
        stack: "at apps/daemon/src/main.ts:1:1",
        processKind: "daemon",
        appVersion: rejected,
        channel: "stable",
        nowMs: Date.parse("2026-12-09T14:00:00Z"),
      })
    ).toBeNull();
  }

  expect(
    buildCrashReport({
      tag: "crash-uncaught",
      stack: "at apps/daemon/src/main.ts:1:1",
      processKind: "daemon",
      appVersion: "0.15.0-nightly.20261209",
      channel: "nightly",
      nowMs: Date.parse("2026-12-09T14:00:00Z"),
    })?.appVersion
  ).toBe("0.15.0-nightly.20261209");
});

test("scrubCpuProfile strips home paths, third-party names and deoptReason, and parses with Traces parser", () => {
  const raw = {
    startTime: 1_000_000,
    endTime: 1_020_000,
    extraSecretField: `${SECRET_HOME}/secret-prompt.txt`,
    samples: [2, 3, 4],
    timeDeltas: [5_000, 10_000, 5_000],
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
        children: [2, 3, 4],
      },
      {
        id: 2,
        callFrame: {
          functionName: "foldTurn",
          scriptId: "42",
          url: `file://${SECRET_HOME}/worktrees/polaris/apps/daemon/src/telemetry/rollup/accumulator.ts?secret=1`,
          lineNumber: 375,
          columnNumber: 12,
        },
        deoptReason: `Secret deopt mentioning ${SECRET_HOME}/workspace`,
        hitCount: 1,
      },
      {
        id: 3,
        callFrame: {
          functionName: "secretCustomerFunction",
          scriptId: "43",
          url: `${SECRET_HOME}/customer-workspace/index.ts`,
          lineNumber: 10,
          columnNumber: 1,
        },
        hitCount: 1,
      },
      {
        id: 4,
        callFrame: {
          functionName: "runEffect",
          scriptId: "44",
          url: `${SECRET_HOME}/polaris/node_modules/effect/dist/esm/Effect.js`,
          lineNumber: 55,
          columnNumber: 4,
        },
        hitCount: 1,
      },
    ],
  };

  const scrubbed = scrubCpuProfile(raw);

  if (scrubbed === null) throw new Error("expected scrubbed CPU Profile");
  const json = JSON.stringify(scrubbed);

  expect(json).not.toContain("alice");
  expect(json).not.toContain("secret");
  expect(json).not.toContain("deoptReason");
  expect(json).not.toContain("customer-workspace");
  expect(json).not.toContain("secretCustomerFunction");
  expect(json).not.toContain("runEffect");

  expect(scrubbed.nodes[0]?.callFrame.functionName).toBe("(root)");
  expect(scrubbed.nodes[1]?.callFrame).toEqual({
    functionName: "foldTurn",
    scriptId: "0",
    url: "@polaris/daemon/src/telemetry/rollup/accumulator.ts",
    lineNumber: 375,
    columnNumber: 12,
  });
  expect(scrubbed.nodes[2]?.callFrame).toEqual({
    functionName: "(external)",
    scriptId: "0",
    url: "",
    lineNumber: -1,
    columnNumber: -1,
  });
  expect(scrubbed.nodes[3]?.callFrame.functionName).toBe("(external)");

  // Compatible with Polaris Traces flame chart parser.
  const parsed = parseProfile(json, "/unused/checkout");

  expect(parsed.durationMs).toBe(20);
  expect(parsed.hotFunctions.some((fn) => fn.name === "foldTurn")).toBe(true);
});

test("isBudgetExceeded checks each budget strictly above its threshold", () => {
  expect(
    isBudgetExceeded({ metric: "workspace-switch", observedMs: 100 }, DEFAULT_PROFILE_BUDGETS)
  ).toBe(false);
  expect(
    isBudgetExceeded({ metric: "workspace-switch", observedMs: 101 }, DEFAULT_PROFILE_BUDGETS)
  ).toBe(true);
  expect(
    isBudgetExceeded({ metric: "frame-budget", observedMs: 16.7 }, DEFAULT_PROFILE_BUDGETS)
  ).toBe(false);
  expect(
    isBudgetExceeded({ metric: "frame-budget", observedMs: 24 }, DEFAULT_PROFILE_BUDGETS)
  ).toBe(true);
  expect(
    isBudgetExceeded({ metric: "turn-latency", observedMs: 5_000 }, DEFAULT_PROFILE_BUDGETS)
  ).toBe(false);
  expect(
    isBudgetExceeded({ metric: "turn-latency", observedMs: 5_500 }, DEFAULT_PROFILE_BUDGETS)
  ).toBe(true);
  expect(isBudgetExceeded({ metric: "turn-latency", observedMs: Number.NaN })).toBe(false);
});
