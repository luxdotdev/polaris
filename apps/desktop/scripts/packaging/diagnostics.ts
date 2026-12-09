import { join } from "node:path";
import {
  CRASH_SOURCES_ASSET,
  ReleasedCrashSources,
  WINDOWS_CRASH_SOURCES_ASSET,
} from "@polaris/telemetry";
import { Schema } from "effect";
import { RELEASE_DIR } from "./archives.ts";
import { readManifest } from "./manifest.ts";

const decodeSources = Schema.decodeUnknownSync(
  Schema.Array(Schema.String).check(Schema.isMinLength(1))
);

const encodeRelease = Schema.encodeSync(Schema.fromJsonString(ReleasedCrashSources));

const readSources = async (dir: string) =>
  decodeSources(await Bun.file(join(dir, "diagnostics-sources.json")).json());

export const writeReleaseCrashSources = async (
  dist: string,
  desktopOut: string,
  windows: boolean
) => {
  const main = join(desktopOut, "main");
  const client = await readSources(main);

  if (windows) {
    await Bun.write(join(main, WINDOWS_CRASH_SOURCES_ASSET), encodeRelease({ daemon: [], client }));

    return;
  }

  const platforms = Object.keys(readManifest(dist).platforms);

  const daemon = [
    ...new Set(
      (await Promise.all(platforms.map((platform) => readSources(join(dist, platform))))).flat()
    ),
  ].sort();

  await Bun.write(join(dist, RELEASE_DIR, CRASH_SOURCES_ASSET), encodeRelease({ daemon, client }));
};
