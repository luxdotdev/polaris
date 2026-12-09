import { readFileSync } from "node:fs";
import { SourceMap } from "node:module";
import { fileURLToPath } from "node:url";
import { crashSourceLocation, type ResolveCrashPosition } from "@polaris/telemetry";
import { Schema } from "effect";

const decodeMap = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      version: Schema.Literal(3),
      sources: Schema.Array(Schema.String),
      names: Schema.Array(Schema.String),
      mappings: Schema.String,
    })
  )
);

const loadMap = (bundle: URL): SourceMap | null => {
  try {
    const map = decodeMap(readFileSync(new URL(`${bundle.href}.diagnostics.json`), "utf8"));

    return new SourceMap({
      ...map,
      file: "",
      sourceRoot: "",
      sourcesContent: [],
      sources: [...map.sources],
      names: [...map.names],
    });
  } catch {
    return null;
  }
};

/** Resolve only the main and preload URLs anchored to the installed main module. */
export const desktopLocationResolver = (main: URL): ResolveCrashPosition => {
  let resolved: ReadonlyMap<string, SourceMap> | undefined;

  const read = () => {
    const maps = new Map<string, SourceMap>();

    if (!main.pathname.endsWith("/out/main/index.js")) return maps;

    for (const bundle of [main, new URL("../preload/index.cjs", main)]) {
      const map = loadMap(bundle);

      if (map === null) continue;
      maps.set(bundle.href, map);
      maps.set(fileURLToPath(bundle), map);
    }

    return maps;
  };

  return (location, { line, column }) => {
    if (line < 1 || column < 1) return null;
    const map = (resolved ??= read()).get(location);

    if (map === undefined) return null;
    const entry = map.findEntry(line - 1, column - 1);

    if (!("originalSource" in entry) || entry.generatedLine !== line - 1) return null;
    const source = crashSourceLocation(entry.originalSource);

    return source === null
      ? null
      : {
          ...source,
          line: entry.originalLine + 1,
          column: entry.originalColumn + 1,
        };
  };
};
