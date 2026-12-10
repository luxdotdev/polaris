import type { TelemetryReport } from "@polaris/telemetry";
import { Schema } from "effect";
import { RELEASES_API } from "../../../update/_lib/releases";
import { parseVersion } from "../../../update/_lib/version";
import type { Fetcher } from "./http";
import type { ReleaseHistory } from "./store";

const Release = Schema.Struct({
  tag_name: Schema.String,
  draft: Schema.Boolean,
  prerelease: Schema.Boolean,
  published_at: Schema.NullOr(Schema.String),
});

const decodePage = Schema.decodeUnknownSync(Schema.Array(Release));

const hasNextPage = /;\s*rel="next"(?:\s*[,;]|$)/;

const maxPages = 50;

function publishedKey(entry: typeof Release.Type, now: number) {
  if (entry.draft || !entry.tag_name.startsWith("v") || entry.published_at === null) return null;
  const published = Date.parse(entry.published_at);

  if (!Number.isFinite(published) || published > now) return null;
  const version = parseVersion(entry.tag_name.slice(1));

  if (!version) return null;

  if (!entry.prerelease && version.prerelease.length === 0) return `stable:${version.text}`;

  if (entry.prerelease && /^\d+\.\d+\.\d+-nightly\.\d{8}$/.test(version.text)) {
    return `nightly:${version.text}`;
  }

  return null;
}

async function fetchPublishedVersions(
  fetcher: Fetcher,
  token: string | undefined,
  now: number,
  remember: ReleaseHistory["remember"]
) {
  const url = new URL(RELEASES_API);

  const headers = new Headers({
    Accept: "application/vnd.github+json",
    "User-Agent": "Polaris-release-feed",
  });

  const signal = AbortSignal.timeout(4_000);

  if (token) headers.set("Authorization", `Bearer ${token}`);
  url.searchParams.set("per_page", "100");

  for (let page = 1; page <= maxPages; page++) {
    url.searchParams.set("page", String(page));

    const response = await fetcher(url.href, {
      headers,
      signal,
      cache: "no-store",
      redirect: "error",
    });

    if (!response.ok) throw new Error("Release feed unavailable");

    const versions = decodePage(await response.json()).flatMap((entry) => {
      const key = publishedKey(entry, now);

      return key === null ? [] : [key];
    });

    await remember(versions);

    // Use the pagination signal, never the URL supplied in the response.
    if (!hasNextPage.test(response.headers.get("link") ?? "")) return;
  }

  throw new Error("Release feed exceeded the page limit");
}

type ReleaseOptions = { fetcher?: Fetcher; token?: string | undefined; now?: () => number };

export function createReleasedVersions(
  history: ReleaseHistory,
  { fetcher = fetch, token, now = Date.now }: ReleaseOptions = {}
) {
  let pending: Promise<boolean> | undefined;

  async function refreshHistory() {
    if (!(await history.startRefresh())) return history.isFresh();

    try {
      await fetchPublishedVersions(fetcher, token, now(), (versions) => history.remember(versions));
      await history.finishRefresh();

      return true;
    } catch {
      return false;
    }
  }

  const refresh = () =>
    (pending ??= refreshHistory().finally(() => {
      pending = undefined;
    }));

  const has = async ({ channel, appVersion }: Pick<TelemetryReport, "channel" | "appVersion">) => {
    const key = `${channel}:${appVersion}`;

    if (await history.has(key)) return true;
    const verified = await refresh();

    if (await history.has(key)) return true;

    if (!verified) throw new Error("Release history could not be refreshed");

    return false;
  };

  return { has, refresh };
}
