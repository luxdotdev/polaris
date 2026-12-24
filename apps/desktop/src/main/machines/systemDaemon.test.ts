/**
 * A development build and the system Daemon (ENG-1077, ADR 0007): a fake Daemon listens on the
 * socket of its own temp home, and `Machines` runs over the `LocalDaemon` the app resolves there.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { installedPaths } from "@polaris/client";
import { HostAccess } from "@polaris/client/access";
import type { DaemonBuild } from "@polaris/client/install";
import { HostId, HostInfo } from "@polaris/protocol";
import { Effect, Layer, ManagedRuntime, SubscriptionRef } from "effect";
import type { HostView } from "../../shared/api.ts";
import { HostDirectory } from "../hosts.ts";
import { resolveLocalDaemon, systemSocket } from "../local/daemon.ts";
import { LocalHost } from "../local/index.ts";
import type { Settings } from "../settings.ts";
import { type MachineError, Machines } from "./service.ts";

const RUNNING = "0.4.0";

/** What a dev Client bundles: `upgradeDue` replaces any other version with it. */
const BUNDLED = "0.5.0-dev.12.abc1234";

let home: string;

let server: Server;

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "pd-"));
  const { binary } = installedPaths(home);

  mkdirSync(dirname(binary), { recursive: true });
  writeFileSync(binary, "");
  server = createServer((socket) => socket.destroy());
  await new Promise<void>((resolve) => server.listen(systemSocket(home), resolve));
});

afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
  rmSync(home, { recursive: true, force: true });
});

const build: DaemonBuild = {
  platform: "darwin-arm64",
  version: BUNDLED,
  sha256: "a".repeat(64),
  files: [],
  bundled: true,
  archive: null,
};

/** This Mac, connected to the fake Daemon, which runs an older version than the app bundles. */
const connected: HostView = {
  key: "local",
  label: "This Mac",
  colour: null,
  alias: null,
  kind: "local",
  proofHarness: false,
  status: {
    state: "connected",
    failure: null,
    attempt: 0,
    since: 0,
    nextAttemptAt: null,
    host: HostInfo.make({
      hostId: HostId.make("host-1"),
      hostname: "this-mac",
      platform: "darwin-arm64",
      daemonVersion: RUNNING,
      homeDir: "/Users/ada",
      startedAt: "2026-12-24T00:00:00.000Z",
    }),
    capabilities: [],
    epoch: 1,
    latencyMs: null,
    lastSeenAt: null,
  },
};

type App = "development" | "unpackaged" | "packaged";

/** `Machines` in an app of that kind, over the system Daemon it finds in the temp home. */
const open = async (app: App) => {
  const daemon = await resolveLocalDaemon({
    dev: app === "development",
    unpackaged: app !== "packaged",
    repoRoot: "/nonexistent",
    env: {},
    systemHome: home,
  });

  const ran: Array<string> = [];
  /** Resolves at the first command run for this Mac. */
  const acted = Promise.withResolvers<void>();
  let settings: Settings = {};

  const access = HostAccess.test((_target, command) => {
    ran.push(command);
    acted.resolve();

    return Effect.succeed({ code: 1, stdout: "", stderr: "a test runs nothing" });
  });

  const directory = Layer.effect(
    HostDirectory,
    Effect.map(SubscriptionRef.make<ReadonlyArray<HostView>>([connected]), (views) =>
      HostDirectory.of({
        views,
        entry: () => undefined,
        // SAFETY: only `retryNow` is called on the connection here.
        connection: () => Effect.succeed({ retryNow: Effect.void } as never),
        add: () => Effect.void,
        remove: () => Effect.void,
      })
    )
  );

  const machines = Machines.layer({
    settings: { get: () => settings, update: (change) => void (settings = change(settings)) },
    approvals: { approved: () => new Set(), approve: () => undefined, forget: () => undefined },
    builds: { source: "repo", forPlatform: () => Effect.succeed([build]) },
    aliases: () => [],
    openTerminal: () => Promise.resolve(),
  });

  const runtime = ManagedRuntime.make(
    Layer.provide(machines, Layer.mergeAll(access, directory, LocalHost.test({ daemon })))
  );

  return { daemon, ran, acted: acted.promise, runtime };
};

const ACTIONS = {
  check: (m: Machines["Service"]) => m.check("local"),
  updateDaemon: (m: Machines["Service"]) => m.updateDaemon("local"),
  startDaemon: (m: Machines["Service"]) => m.startDaemon("local"),
  restartDaemon: (m: Machines["Service"]) => m.restartDaemon("local"),
};

// The local Host on Windows runs `polaris.exe` itself, without a channel's shell to record.
describe.skipIf(process.platform === "win32")("the system Daemon (ENG-1077)", () => {
  test.each(["development", "unpackaged"] as const)(
    "a %s build connects to it and never installs, upgrades or restarts it",
    async (app) => {
      const t = await open(app);

      expect(t.daemon.socketPath).toBe(systemSocket(home));

      for (const use of Object.values(ACTIONS)) {
        const error = await t.runtime.runPromise(
          Machines.use((m) => Effect.flip(Effect.asVoid<unknown, MachineError, never>(use(m))))
        );

        expect(error.message).toContain("doesn't install, upgrade or restart");
      }

      // Rerun the background check to its end: this answers only once it has passed every Host.
      await t.runtime.runPromise(Machines.use((m) => m.setKeepDaemonsUpToDate(true)));

      const [mac] = await t.runtime.runPromise(Machines.use((m) => SubscriptionRef.get(m.views)));

      expect(mac?.daemon).toMatchObject({ managed: false, updateAvailable: false });
      expect(mac?.install).toBeNull();
      expect(t.ran).toEqual([]);
      await t.runtime.dispose();
    }
  );

  test("the packaged app still checks it in the background and upgrades it", async () => {
    const t = await open("packaged");

    await t.runtime.runPromise(Machines.use((m) => SubscriptionRef.get(m.views)));
    await t.acted;
    expect(t.ran.length).toBeGreaterThan(0);
    await t.runtime.dispose();
  });
});
