import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { EXTERNAL_CRASH_FRAME, scrubCrashStack } from "@polaris/telemetry";
import { desktopLocationResolver } from "./locations.ts";

test("Desktop keeps mapped first-party frames, not dependency positions in the same bundle", async () => {
  const root = mkdtempSync(join(tmpdir(), "desktop-crash-locations-"));

  try {
    const main = pathToFileURL(join(root, "out/main/index.js"));
    const preload = new URL("../preload/index.cjs", main);

    const bundleMap = {
      version: 3,
      names: [],
      sources: ["apps/desktop/src/main/index.ts", ""],
      mappings: "AAAA,UCAA;",
    };

    const mapPath = (bundle: URL) => new URL(`${bundle.href}.crash-map.json`);
    await Bun.write(mapPath(main), JSON.stringify(bundleMap));
    await Bun.write(
      mapPath(preload),
      JSON.stringify({
        ...bundleMap,
        sources: ["apps/desktop/src/preload/index.ts", ""],
      })
    );
    const message = `Demo\n    at MessageOnly (${main.href}:1:1)`;

    const stack = [
      `Error: ${message}`,
      `    at handleCrash (${main.href}:1:1)`,
      `    at Dependency (${main.href}:1:11)`,
      `    at readBridge (${preload.href}:1:1)`,
      `    at PreloadDependency (${preload.href}:1:11)`,
      `    at Unmapped (${main.href}:2:1)`,
      "    at Lookalike (/private/out/main/index.js:1:1)",
    ].join("\n");

    expect(scrubCrashStack({ message, stack }, desktopLocationResolver(main))).toEqual([
      {
        package: "@polaris/desktop",
        file: "src/main/index.ts",
        line: 1,
        column: 1,
        fn: "handleCrash",
      },
      EXTERNAL_CRASH_FRAME,
      {
        package: "@polaris/desktop",
        file: "src/preload/index.ts",
        line: 1,
        column: 1,
        fn: "readBridge",
      },
      EXTERNAL_CRASH_FRAME,
      EXTERNAL_CRASH_FRAME,
      EXTERNAL_CRASH_FRAME,
    ]);
    rmSync(mapPath(main));
    expect(desktopLocationResolver(main)(main.href, { line: 1, column: 1 })).toBeNull();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
