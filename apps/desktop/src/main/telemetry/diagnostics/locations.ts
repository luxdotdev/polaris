import { fileURLToPath } from "node:url";
import {
  crashSourceLocation,
  type CrashLocation,
  type ResolveCrashPosition,
} from "@polaris/telemetry/crash";

declare const POLARIS_DESKTOP_CRASH_SOURCES: ReadonlyArray<string>;

const embeddedSources = (): ReadonlyArray<string> => {
  try {
    return POLARIS_DESKTOP_CRASH_SOURCES;
  } catch {
    return [];
  }
};

const bundleFiles = new Set(["out/main/index.js", "out/preload/index.cjs"]);

/** Build exact location keys relative to the running app, not relative to a reported frame. */
export const desktopLocationResolver = (
  main: URL,
  sources = embeddedSources()
): ResolveCrashPosition => {
  const files = new Map<string, CrashLocation>();

  if (main.pathname.endsWith("/out/main/index.js")) {
    const root = new URL("../../", main);

    for (const path of sources) {
      const source = bundleFiles.has(path)
        ? { package: "@polaris/desktop" as const, file: path }
        : crashSourceLocation(path);

      if (source === null) continue;
      const url = new URL(path.startsWith("apps/desktop/") ? source.file : path, root);

      files.set(url.href, source);
      files.set(fileURLToPath(url), source);
    }
  }

  return (location, position) => {
    const source = files.get(location);

    return source === undefined ? null : { ...source, ...position };
  };
};
