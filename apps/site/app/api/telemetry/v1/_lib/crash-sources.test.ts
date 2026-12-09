import { expect, test } from "bun:test";
import { releaseCrashSources } from "./crash-sources";

const DOWNLOAD = "https://github.com/luxdotdev/polaris/releases/download/";

const URL = `${DOWNLOAD}v1.2.3/polaris-diagnostics-sources.json`;

const WINDOWS = `${DOWNLOAD}v1.2.3/polaris-diagnostics-sources-windows.json`;

test("using official Release assets scopes membership to the version and process", async () => {
  const reads: Array<string> = [];

  const load = releaseCrashSources(
    async (url) => {
      reads.push(url);

      if (url === URL) {
        return Response.json({
          daemon: ["apps/daemon/src/engine/Engine.ts"],
          client: ["apps/desktop/src/main/telemetry/diagnostics/scrub.ts"],
        });
      }

      if (url === WINDOWS)
        return Response.json({ daemon: [], client: ["packages/client/src/connection.ts"] });

      return new Response(null, { status: 404 });
    },
    () => 0
  );

  const daemon = await load({ appVersion: "1.2.3", processKind: "daemon" });
  const client = await load({ appVersion: "1.2.3", processKind: "client" });

  expect([...daemon]).toEqual(["@polaris/daemon/src/engine/Engine.ts"]);
  expect([...client]).toEqual([
    "@polaris/desktop/src/main/telemetry/diagnostics/scrub.ts",
    "@polaris/client/src/connection.ts",
  ]);
  expect(await load({ appVersion: "1.2.3", processKind: "daemon" })).toBe(daemon);
  expect(await load({ appVersion: "1.2.4", processKind: "daemon" })).toEqual(new Set());
  expect(reads).toEqual([URL, URL, WINDOWS, `${DOWNLOAD}v1.2.4/polaris-diagnostics-sources.json`]);
});

test("an invalid asset cannot make private paths eligible for ingest", async () => {
  const load = releaseCrashSources(
    async () => Response.json({ daemon: ["/Users/example/engine.ts"], client: [] }),
    () => 0
  );

  const outcome = await load({ appVersion: "1.2.3", processKind: "daemon" }).catch(
    (error: Error) => error.message
  );

  expect(outcome).toBe("Invalid release Diagnostics manifest");
});
