import { expect, test } from "bun:test";
import { crashReportFromEntry, EXTERNAL_CRASH_FRAME, scrubDesktopCpuProfile } from "./scrub.ts";

const privateLocations = [
  "/Users/example/work/apps/desktop/src/LooksLikeSymbol.ts",
  "/Users/example/work/node_modules/@polaris/desktop/src/main/index.ts",
  "/Users/example/work/resources/app.asar/out/main/index.js",
  "app://polaris/assets/LooksLikeSymbol.js",
];

test("Desktop crash scrubbing ignores multiline messages and makes lookalike source paths opaque", () => {
  const message = [
    "Demo message@/Users/example/work/apps/desktop/src/MessageOnly.ts:1:2",
    "    at MessageLine (/Users/example/work/apps/desktop/src/AnotherMessage.ts:3:4)",
  ].join("\n");

  const stack = [
    `Error: ${message}`,
    ...privateLocations.map((url) => `    at PrivateSymbol (${url}:3:7)`),
  ].join("\n");

  const report = crashReportFromEntry(
    { process: "main", kind: "preload-error", message, stack },
    { appVersion: "0.14.0", channel: "stable", performanceClass: "mid", nowMs: 0 }
  );

  expect(report?.frames).toEqual(privateLocations.map(() => EXTERNAL_CRASH_FRAME));
});

test("Desktop profile scrubbing makes lookalike source paths opaque", () => {
  const profile = scrubDesktopCpuProfile({
    startTime: 0,
    endTime: 10,
    nodes: privateLocations.map((url, id) => ({
      id,
      callFrame: { url, functionName: "PrivateSymbol", lineNumber: 3, columnNumber: 7 },
    })),
  });

  expect(profile?.nodes.map((node) => node.callFrame)).toEqual(
    privateLocations.map(() => ({
      functionName: "(external)",
      url: "",
      scriptId: "0",
      lineNumber: -1,
      columnNumber: -1,
    }))
  );
});
