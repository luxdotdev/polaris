import { readFileSync } from "node:fs";
import { SourceMap } from "node:module";
import { fileURLToPath } from "node:url";
import { crashSourceLocation, type ResolveCrashPosition } from "@polaris/telemetry/crash";
import { Schema } from "effect";

const decodeMap = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      version: Schema.Literal(3),
      names: Schema.Array(Schema.String),
      sources: Schema.Array(Schema.String),
      mappings: Schema.String,
    })
  )
);

const loadMap = (bundle: URL) => {
  try {
    const raw = readFileSync(new URL(`${bundle.href}.crash-map.json`), "utf8");

    const { sources, names, ...map } = decodeMap(raw);

    return new SourceMap({
      ...map,
      sources: [...sources],
      names: [...names],
      file: "",
      sourcesContent: [],
      sourceRoot: "",
    });
  } catch {
    return null;
  }
};

/** Resolve only positions from the actual bundles, using their build-time source maps. */
export const desktopLocationResolver = (main: URL): ResolveCrashPosition => {
  if (main.protocol !== "file:" || !main.pathname.endsWith("/out/main/index.js")) return () => null;
  const preload = new URL("../preload/index.cjs", main);
  const mainPath = fileURLToPath(main);
  const preloadPath = fileURLToPath(preload);
  let mainMap: SourceMap | null | undefined;
  let preloadMap: SourceMap | null | undefined;

  const mapFor = (location: string) => {
    if (location === main.href || location === mainPath) {
      if (mainMap === undefined) mainMap = loadMap(main);

      return mainMap;
    }

    if (location === preload.href || location === preloadPath) {
      if (preloadMap === undefined) preloadMap = loadMap(preload);

      return preloadMap;
    }

    return null;
  };

  return (location, { line, column }) => {
    if (line < 1 || column < 1) return null;
    const entry = mapFor(location)?.findEntry(line - 1, column - 1);

    if (
      entry === undefined ||
      !("generatedLine" in entry) ||
      entry.generatedLine !== line - 1 ||
      !entry.originalSource
    )
      return null;
    const source = crashSourceLocation(entry.originalSource);

    return source === null
      ? null
      : { ...source, line: entry.originalLine + 1, column: entry.originalColumn + 1 };
  };
};
