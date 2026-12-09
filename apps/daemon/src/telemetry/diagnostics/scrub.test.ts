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

test("Daemon crash retains an exact source location after the complete error message", () => {
  const location = new URL("../../engine/session.ts", import.meta.url).href;
  const message = `${SECRET_MESSAGE}\n    at MessageOnly (${location}:11:22)`;

  const stack = [
    `Error: ${message}`,
    `    at async restart (${location}:200:10)`,
    `    at Object.restart (${location}:201:10)`,
    `    at PrivateSymbol (${SECRET_HOME}/apps/daemon/src/engine/session.ts:2:3)`,
  ].join("\n");

  const report = buildCrashReport({
    tag: "crash-uncaught",
    stack: { stack, message },
    processKind: "daemon",
    appVersion: "0.14.0",
    channel: "stable",
    performanceClass: "mid",
    nowMs: Date.parse("2026-12-09T14:32:10Z"),
  });

  const validated = decodeCrash(report);
  expect(validated.hour).toBe("2026-12-09T14:00:00Z");
  expect(validated.frames).toEqual([
    {
      package: "@polaris/daemon",
      file: "src/engine/session.ts",
      line: 200,
      column: 10,
      fn: "restart",
    },
    {
      package: "@polaris/daemon",
      file: "src/engine/session.ts",
      line: 201,
      column: 10,
      fn: "<anonymous>",
    },
    EXTERNAL_CRASH_FRAME,
  ]);
});

test("scrubStack caps frames at 64", () => {
  const stack = [
    "Error: Demo",
    ...Array.from({ length: 80 }, (_, i) => `    at privateFn (/example/work/file.ts:${i + 1}:1)`),
  ].join("\n");

  const frames = scrubStack(stack, { message: "Demo" });

  expect(frames).toHaveLength(MAX_CRASH_FRAMES);
  expect(frames.every((frame) => frame === EXTERNAL_CRASH_FRAME)).toBe(true);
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
          url: new URL("../rollup/accumulator.ts", import.meta.url).href,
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
