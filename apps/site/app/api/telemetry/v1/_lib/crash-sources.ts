import {
  CRASH_SOURCES_ASSET,
  ReleasedCrashSources,
  WINDOWS_CRASH_SOURCES_ASSET,
  crashSourceMembership,
  type CrashReport,
} from "@polaris/telemetry";
import { decodeBody, type Fetcher } from "./http";

const MAX_MANIFEST_BYTES = 1_000_000;

const CACHE_ENTRIES = 24;

const CACHE_MS = 5 * 60_000;

const DOWNLOAD = "https://github.com/luxdotdev/polaris/releases/download/";

const fetchManifest = async (
  fetcher: Fetcher,
  version: CrashReport["appVersion"],
  asset: typeof CRASH_SOURCES_ASSET | typeof WINDOWS_CRASH_SOURCES_ASSET
) => {
  const url = `${DOWNLOAD}v${encodeURIComponent(version)}/${asset}`;
  const response = await fetcher(url, { signal: AbortSignal.timeout(4_000) });

  if (response.status === 404) return null;

  if (!response.ok) throw new Error("Release Diagnostics manifest unavailable");
  const manifest = await decodeBody(response, MAX_MANIFEST_BYTES, ReleasedCrashSources);

  if (manifest instanceof Response) throw new Error("Invalid release Diagnostics manifest");

  return manifest;
};

export type LoadCrashSources = (
  report: Pick<CrashReport, "appVersion" | "processKind">
) => Promise<ReadonlySet<string>>;

export const releaseCrashSources = (fetcher: Fetcher, now: () => number): LoadCrashSources => {
  const cache = new Map<
    string,
    { readonly until: number; readonly files: Promise<ReadonlySet<string>> }
  >();

  const load: LoadCrashSources = async ({ appVersion, processKind }) => {
    const base = fetchManifest(fetcher, appVersion, CRASH_SOURCES_ASSET);

    if (processKind === "daemon") return crashSourceMembership((await base)?.daemon ?? []);

    const [mac, windows] = await Promise.all([
      base,
      fetchManifest(fetcher, appVersion, WINDOWS_CRASH_SOURCES_ASSET),
    ]);

    return crashSourceMembership([...(mac?.client ?? []), ...(windows?.client ?? [])]);
  };

  return (report) => {
    const key = `${report.processKind}:${report.appVersion}`;
    const cached = cache.get(key);
    const at = now();

    if (cached !== undefined && at < cached.until) return cached.files;
    cache.delete(key);

    if (cache.size >= CACHE_ENTRIES) {
      const oldest = cache.keys().next().value;

      if (oldest !== undefined) cache.delete(oldest);
    }

    const files = load(report);

    cache.set(key, { until: at + CACHE_MS, files });

    return files;
  };
};
