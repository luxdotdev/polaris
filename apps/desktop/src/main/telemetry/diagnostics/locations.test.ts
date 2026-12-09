import { expect, test } from "bun:test";
import { EXTERNAL_CRASH_FRAME, scrubCrashStack } from "@polaris/telemetry";
import { desktopLocationResolver } from "./locations.ts";

const root = new URL("file:///installed/Polaris/Resources/app.asar/");

const main = new URL("out/main/index.js", root);

const preload = new URL("out/preload/index.cjs", root);

const deep = new URL("src/main/telemetry/diagnostics/locations.ts", root);

const shipped = [
  "out/main/index.js",
  "out/preload/index.cjs",
  "apps/desktop/src/main/telemetry/diagnostics/locations.ts",
];

test("Desktop retains exact shipped bundle and source locations without a runtime sourcemap", () => {
  const message = `Demo\n    at MessageOnly (${deep.href}:100:1)`;

  const stack = [
    `Error: ${message}`,
    `    at handleCrash (${main.href}:11:2)`,
    `    at readBridge (${preload.href}:22:3)`,
    `    at lookup (${deep.href}:33:4)`,
    "    at PrivateSymbol (/Users/example/Resources/app.asar/out/main/index.js:1:1)",
    `    at Unlisted (${new URL("src/main/Unlisted.ts", root).href}:1:1)`,
    `    at Object.notAnIdentifier (${deep.href}:33:4)`,
  ].join("\n");

  const frames = scrubCrashStack({ message, stack }, desktopLocationResolver(main, shipped));

  expect(frames).toEqual([
    {
      package: "@polaris/desktop",
      file: "out/main/index.js",
      line: 11,
      column: 2,
      fn: "handleCrash",
    },
    {
      package: "@polaris/desktop",
      file: "out/preload/index.cjs",
      line: 22,
      column: 3,
      fn: "readBridge",
    },
    {
      package: "@polaris/desktop",
      file: "src/main/telemetry/diagnostics/locations.ts",
      line: 33,
      column: 4,
      fn: "lookup",
    },
    EXTERNAL_CRASH_FRAME,
    EXTERNAL_CRASH_FRAME,
    EXTERNAL_CRASH_FRAME,
  ]);
  expect(desktopLocationResolver(main, [])(main.href, { line: 1, column: 1 })).toBeNull();
});
