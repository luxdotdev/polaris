import type { Fetcher } from "./http";
import type { TelemetryReport } from "@polaris/telemetry";
import { Schema } from "effect";
import { RELEASES_API, RELEASE_TTL_MS } from "../../../update/_lib/releases";
import { parseVersion } from "../../../update/_lib/version";

const decodeFeed = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({
      tag_name: Schema.String,
      draft: Schema.Boolean,
      prerelease: Schema.Boolean,
      published_at: Schema.NullOr(Schema.String),
    })
  )
);

export function createReleasedVersions(fetcher: Fetcher = fetch, now = Date.now) {
  let cache: { versions: Set<string>; until: number } | undefined;
  let pending: Promise<Set<string>> | undefined;

  async function load() {
    const response = await fetcher(RELEASES_API, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "Polaris-release-feed" },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
    });

    if (!response.ok) throw new Error("Release feed unavailable");
    const versions = new Set<string>();

    for (const entry of decodeFeed(await response.json())) {
      if (entry.draft || !entry.tag_name.startsWith("v") || entry.published_at === null) continue;

      if (
        !Number.isFinite(Date.parse(entry.published_at)) ||
        Date.parse(entry.published_at) > now()
      )
        continue;
      const version = parseVersion(entry.tag_name.slice(1));

      if (!version) continue;

      if (!entry.prerelease && version.prerelease.length === 0)
        versions.add(`stable:${version.text}`);

      if (entry.prerelease && /^\d+\.\d+\.\d+-nightly\.\d{8}$/.test(version.text)) {
        versions.add(`nightly:${version.text}`);
      }
    }

    cache = { versions, until: now() + RELEASE_TTL_MS };

    return versions;
  }

  return async ({ channel, appVersion }: Pick<TelemetryReport, "channel" | "appVersion">) => {
    const key = `${channel}:${appVersion}`;

    if (cache && now() < cache.until) return cache.versions.has(key);
    pending ??= load().finally(() => {
      pending = undefined;
    });

    return (await pending).has(key);
  };
}
