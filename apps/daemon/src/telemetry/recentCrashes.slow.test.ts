import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { connectRpc, socketTransport } from "@polaris/client";
import { crashSignatureFromStack } from "@polaris/feedback/crashSignature";
import { localEndpoint } from "@polaris/protocol/endpoint";
import { Effect } from "effect";
import { scopedTempDir, tempDir } from "../platform/tempDir.testing.ts";
import { TEST_USER_KEY } from "../transport/userAccess.testing.ts";
import { startServer } from "../transport/server.ts";
import { watchDaemonCrashes } from "./recentCrashes.ts";

const stack = (i: number) =>
  `Error: private\n    at run${i} (/home/user/apps/daemon/src/main.ts:5:2)`;

test("fatal errors retain only the four newest fingerprints outside Diagnostics", async () => {
  const root = tempDir();
  const target = new EventEmitter();

  for (const batch of [
    [0, 1, 2],
    [3, 4, 5],
  ]) {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* watchDaemonCrashes(root, target);

          for (const i of batch) {
            const error = new Error("private");
            error.stack = stack(i);
            target.emit("uncaughtExceptionMonitor", error, "uncaughtException");
          }
        })
      )
    );
    expect(target.listenerCount("uncaughtExceptionMonitor")).toBe(0);
  }

  const recent = await Effect.runPromise(Effect.scoped(watchDaemonCrashes(root, target)));
  expect(recent.map((c) => c.signature)).toEqual(
    [2, 3, 4, 5].map((i) => crashSignatureFromStack(stack(i))!)
  );
  const file = readFileSync(join(root, "recent-crashes.json"), "utf8");
  expect(file).not.toContain("private");
  expect(file).not.toContain("/home");
});

test("a fatal exit with telemetry off reaches the next Daemon's hello without a report", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* scopedTempDir("pl-crash-", { short: true });

        const child = Bun.spawnSync(
          [
            process.execPath,
            "-e",
            `
      import { Effect } from "effect";
      import { startServer } from "./src/transport/server.ts";
      import { localEndpoint } from "@polaris/protocol/endpoint";
      import { DEFAULT_PRODUCT_TELEMETRY_SETTINGS, PRODUCT_TELEMETRY_SETTING_KEY } from "@polaris/protocol";
      import { hostSettings } from "./src/settings/index.ts";
      import { DaemonDiagnostics, daemonDiagnosticsLayer } from "./src/telemetry/diagnostics/lazy.ts";
      const root = process.env.POLARIS_HOME;
      const settingsPath = root + '/settings.json';
      hostSettings(settingsPath).set(PRODUCT_TELEMETRY_SETTING_KEY, {
        ...DEFAULT_PRODUCT_TELEMETRY_SETTINGS, explicit: true, crashReports: false, usageMetrics: false,
      });
      const diagnostics = daemonDiagnosticsLayer({
        settingsPath, telemetryDir: root + '/telemetry', env: {},
        build: { channel: 'stable', isDevelopment: false }, version: '0.14.0',
      });
      await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
        yield* DaemonDiagnostics;
        yield* startServer({ root, socketPath: localEndpoint(root), lockPath: root + '/daemon.lock' });
        yield* Effect.promise(() => new Promise((resolve) => {
          setImmediate(() => {
            setImmediate(resolve);
            const error = new Error("private");
            error.stack = ${JSON.stringify(stack(1))};
            throw error;
          });
        }));
      }).pipe(Effect.provide(diagnostics))));
    `,
          ],
          {
            cwd: join(import.meta.dir, "../.."),
            env: { ...process.env, POLARIS_HOME: root, POLARIS_TELEMETRY: "no" },
          }
        );

        expect(child.exitCode).toBe(1);
        expect(child.stderr.toString()).toContain("error: private");
        expect(existsSync(join(root, "telemetry", "crashes.json"))).toBe(false);

        const server = yield* startServer({
          root,
          socketPath: localEndpoint(root),
          lockPath: join(root, "daemon.lock"),
        });

        const rpc = yield* connectRpc(yield* socketTransport(server.socketPath));

        const hello = {
          clientName: "test",
          clientVersion: "0",
          deviceLabel: "test",
          capabilities: ["host.any-platform"] as const,
        };

        const { host, userAccess } = yield* rpc.client.hello({ ...hello, ...TEST_USER_KEY });
        expect(userAccess).toBe(true);
        const other = yield* connectRpc(yield* socketTransport(server.socketPath));
        const keyless = yield* other.client.hello(hello);
        expect(keyless.userAccess).toBe(false);
        expect(keyless.host.recentCrashes).toBeUndefined();
        expect(host.recentCrashes?.map((c) => c.signature)).toEqual([
          crashSignatureFromStack(stack(1))!,
        ]);
      })
    )
  );
});
