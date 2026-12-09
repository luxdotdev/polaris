import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { scrubCrashStack, EXTERNAL_CRASH_FRAME } from "@polaris/telemetry";
import { desktopLocationResolver } from "./locations.ts";

const writeMap = (bundle: string, shipped: string, mappings: string) => {
  mkdirSync(dirname(bundle), { recursive: true });
  writeFileSync(
    `${bundle}.diagnostics.json`,
    JSON.stringify({
      version: 3,
      sources: [shipped, ""],
      names: [],
      mappings,
    })
  );
};

test("Desktop resolves only mapped product code in the installed main and preload bundles", () => {
  const root = mkdtempSync(join(tmpdir(), "polaris-desktop-diagnostics-"));
  const main = join(root, "out/main/index.js");
  const preload = join(root, "out/preload/index.cjs");
  const url = pathToFileURL(main);
  const mainSource = "apps/desktop/src/main/telemetry/diagnostics/locations.ts";
  const shared = "packages/client/src/connection.ts";

  try {
    // Generated line 1 maps to original line 3; line 2 maps into an external source slot.
    writeMap(main, mainSource, "AAEA;ACFA");
    writeMap(preload, shared, "AAAA");

    const stack = [
      "Error: Demo",
      `    at handleCrash (${url.href}:1:1)`,
      `    at ExternalSymbol (${url.href}:2:1)`,
      `    at connect (${preload}:1:1)`,
      "    at PrivateSymbol (/Users/example/Resources/app.asar/out/main/index.js:1:1)",
    ].join("\n");

    const frames = scrubCrashStack({ message: "Demo", stack }, desktopLocationResolver(url));

    expect(frames).toEqual([
      {
        package: "@polaris/desktop",
        file: "src/main/telemetry/diagnostics/locations.ts",
        line: 3,
        column: 1,
        fn: "handleCrash",
      },
      EXTERNAL_CRASH_FRAME,
      { package: "@polaris/client", file: "src/connection.ts", line: 1, column: 1, fn: "connect" },
      EXTERNAL_CRASH_FRAME,
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
