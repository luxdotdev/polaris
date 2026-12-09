/** Build steps shared by `build.ts` and `dev.ts`. */
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { bundleDiagnosticSources, trackedSources } from "../../../../scripts/diagnosticsSources.ts";
import { APP_DIR, OUT_DIR, REPO_ROOT, stockElectronBinary } from "./electron.ts";
import { prepareDaemonBuilds } from "./daemonBuilds.ts";

export { APP_DIR, electronBinary, OUT_DIR, REPO_ROOT } from "./electron.ts";

const check = (result: Bun.BuildOutput, what: string) => {
  if (result.success) return;

  for (const log of result.logs) console.error(log);

  throw new Error(`${what} build failed`);
};

/** Main (ESM) and preload (CommonJS: sandboxed preloads can't be modules). */
export const buildMain = async (options: { readonly minify?: boolean } = {}) => {
  const common = {
    target: "node" as const,
    // koffi loads its native module at runtime; packaging stages it (ADR 0062).
    external: ["electron", "koffi"],
    minify: options.minify ?? false,
  };

  const main = {
    ...common,
    entrypoints: [join(APP_DIR, "src/main/index.ts")],
    outdir: join(OUT_DIR, "main"),
    format: "esm" as const,
  };

  const preload = {
    ...common,
    entrypoints: [join(APP_DIR, "src/preload/index.ts")],
    outdir: join(OUT_DIR, "preload"),
    naming: "[name].cjs",
    format: "cjs" as const,
  };

  const sourceOptions = {
    root: REPO_ROOT,
    app: "desktop" as const,
    checkedIn: trackedSources(REPO_ROOT),
  };

  const discover = async (config: Bun.BuildConfig & { outdir: string }, name: string) => {
    const scratch = mkdtempSync(join(tmpdir(), "polaris-desktop-diagnostics-"));

    try {
      const output = await Bun.build({ ...config, outdir: scratch, sourcemap: "external" });

      check(output, `${name} sources`);
      const sources = await bundleDiagnosticSources(output.outputs, sourceOptions, "map");

      const entries = output.outputs
        .filter(({ kind }) => kind === "entry-point")
        .map(({ path }) => join(config.outdir, relative(scratch, path)))
        .map((path) => relative(APP_DIR, path).split(sep).join("/"));

      return [...sources, ...entries];
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  };

  const sources = [
    ...new Set([...(await discover(main, "main")), ...(await discover(preload, "preload"))]),
  ].sort();

  check(
    await Bun.build({
      ...main,
      define: { POLARIS_DESKTOP_CRASH_SOURCES: JSON.stringify(sources) },
    }),
    "main"
  );
  check(await Bun.build(preload), "preload");
};

export const buildRenderer = async () => {
  const { build } = await import("vite");

  await build({ configFile: join(APP_DIR, "vite.config.ts"), logLevel: "warn" });
};

/** Copies Electron.app to `out/Polaris.app` with the built app in `Resources/app`. */
export const bundleApp = async (): Promise<string> => {
  await prepareDaemonBuilds();
  const electronApp = join(dirname(stockElectronBinary()), "../..");
  const target = join(OUT_DIR, "Polaris.app");

  rmSync(target, { recursive: true, force: true });
  cpSync(electronApp, target, { recursive: true, verbatimSymlinks: true });

  const resources = join(target, "Contents/Resources/app");
  cpSync(
    process.env.POLARIS_DESKTOP_DAEMON_DIST ?? join(REPO_ROOT, "apps/daemon/dist"),
    join(target, "Contents/Resources/daemon"),
    { recursive: true }
  );

  mkdirSync(resources, { recursive: true });
  // SAFETY: our own package.json, which always has a version.
  const pkg = (await Bun.file(join(APP_DIR, "package.json")).json()) as { version: string };

  writeFileSync(
    join(resources, "package.json"),
    JSON.stringify(
      {
        name: "polaris",
        productName: "Polaris",
        version: pkg.version,
        type: "module",
        main: "out/main/index.js",
      },
      null,
      2
    )
  );

  for (const dir of ["main", "preload", "renderer"]) {
    cpSync(join(OUT_DIR, dir), join(resources, "out", dir), { recursive: true });
  }

  const plist = join(target, "Contents/Info.plist");

  for (const key of ["CFBundleName", "CFBundleDisplayName"]) {
    Bun.spawnSync(["plutil", "-replace", key, "-string", "Polaris", plist]);
  }

  Bun.spawnSync(["plutil", "-replace", "CFBundleIdentifier", "-string", "dev.lux.polaris", plist]);

  // The generated app icon (design/scripts/gen_app_icon.py) over Electron's.
  const icon = join(REPO_ROOT, "design/assets/app-icon/Polaris.icns");

  if (existsSync(icon)) cpSync(icon, join(target, "Contents/Resources/electron.icns"));

  return target;
};
