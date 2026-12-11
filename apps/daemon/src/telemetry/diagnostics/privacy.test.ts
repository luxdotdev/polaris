import { expect, test } from "bun:test";
import { scrubCpuProfile } from "./profileScrub.ts";
import { EXTERNAL_CRASH_FRAME, scrubStack } from "./scrub.ts";

const privateLocations = [
  "/Users/example/work/apps/daemon/src/LooksLikeSymbol.ts",
  "/Users/example/work/node_modules/@polaris/daemon/src/main.ts",
  "/Users/example/work/apps/daemon/src/main.ts",
  "/$bunfs/root/apps/daemon/src/LooksLikeSymbol.ts",
];

test("Daemon crash scrubbing does not mine unverified message text for frames", () => {
  const stack = [
    "Error: Demo message@/Users/example/work/apps/daemon/src/MessageOnly.ts:1:2",
    "    at MessageLine (/Users/example/work/apps/daemon/src/AnotherMessage.ts:3:4)",
  ].join("\n");

  expect(scrubStack(stack)).toEqual([]);
});

test("Daemon profile scrubbing makes lookalike source paths opaque", () => {
  const profile = scrubCpuProfile({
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

test("Daemon crash scrubbing makes lookalike source paths opaque", () => {
  const stack = [
    "Error: Demo",
    ...privateLocations.map((url) => `    at PrivateSymbol (${url}:3:7)`),
  ].join("\n");

  expect(scrubStack(stack, { message: "Demo" })).toEqual(
    privateLocations.map(() => EXTERNAL_CRASH_FRAME)
  );
});
