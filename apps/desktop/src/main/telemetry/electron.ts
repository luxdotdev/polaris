/**
 * The Desktop App's Telemetry Reports wired to Electron: keys in `SecureStorage` (the OS keychain
 * through `safeStorage`), memory from `app.getAppMetrics`, startup to the first window's paint.
 */
import { availableParallelism, totalmem } from "node:os";
import { join } from "node:path";
import { app, type BrowserWindow, screen } from "electron";
import { performanceClass } from "@polaris/telemetry/performanceClass";
import { Effect, Layer, Option } from "effect";
import { internetFetch } from "../net.ts";
import { SecureStorage } from "../secure/index.ts";
import type { Settings } from "../settings.ts";
import { clientTelemetryBuild, clientTelemetryEnv, onProductTelemetryChange } from "./consent.ts";
import { type ClientTelemetry, createClientTelemetry } from "./index.ts";

/** The keychain entry holding this install's Installation ID and its secret keys. */
export const IDENTITY_KEY = "telemetry/installation";

const KIB_PER_MB = 1024;

/** Main and renderer working sets (Electron reports KiB); GPU and utilities are left out. */
const appMemoryMb = () =>
  app
    .getAppMetrics()
    .filter((p) => p.type === "Browser" || p.type === "Tab")
    .reduce((sum, p) => sum + p.memory.workingSetSize, 0) / KIB_PER_MB;

const os = (): "darwin" | "linux" | "windows" => {
  if (process.platform === "darwin" || process.platform === "linux") return process.platform;

  return "windows";
};

const environment = () => ({
  os: os(),
  arch: process.arch === "arm64" ? ("arm64" as const) : ("x64" as const),
  performanceClass: performanceClass({
    cores: availableParallelism(),
    memGB: totalmem() / 2 ** 30,
  }),
  harnesses: [],
});

/**
 * Starts this app's reporter. `POLARIS_DESKTOP_TELEMETRY_HOLD=1` (unpackaged scripts only) lets a
 * dev build collect and queue, held, so budgets can measure it; nothing is ever sent from it.
 */
export const startClientTelemetry = (input: {
  readonly secureStorage: Layer.Layer<SecureStorage>;
  readonly settings: () => Settings;
}): ClientTelemetry => {
  const run = <A, E>(effect: Effect.Effect<A, E, SecureStorage>) =>
    Effect.runPromise(Effect.provide(effect, input.secureStorage));

  const hold = !app.isPackaged && process.env.POLARIS_DESKTOP_TELEMETRY_HOLD === "1";
  const built = clientTelemetryBuild(app.getVersion(), app.isPackaged);

  const settings = () => {
    const chosen = input.settings().productTelemetry;

    return hold && chosen !== undefined ? { ...chosen, noticeDismissedAt: null } : chosen;
  };

  const telemetry = createClientTelemetry({
    dir: join(app.getPath("userData"), "telemetry"),
    settings,
    preexisting: input.settings().welcomeSeen === true,
    env: clientTelemetryEnv(process.env),
    build: hold ? { ...built, isDevelopment: false } : built,
    version: app.getVersion(),
    identity: {
      read: () =>
        run(SecureStorage.use((s) => s.get(IDENTITY_KEY))).then(
          Option.getOrUndefined,
          () => undefined
        ),
      write: (body) => run(SecureStorage.use((s) => s.set(IDENTITY_KEY, body))),
    },
    environment,
    memoryMb: appMemoryMb,
    refreshHz: () => screen.getPrimaryDisplay().displayFrequency || 60,
    delivery: { request: internetFetch },
  });

  const unsubscribe = onProductTelemetryChange(telemetry.consentChanged);

  // Startup: process start to the first window ready to show.
  app.once("browser-window-created", (_event, win: BrowserWindow) =>
    win.once("ready-to-show", () => void telemetry.startup(process.uptime() * 1000))
  );
  app.once("will-quit", () => {
    unsubscribe();
    telemetry.stop();
  });

  return telemetry;
};
