import { type DocsBundle, loadBundle } from "@polaris/docs";
import { Schema } from "effect";

const Releases = Schema.Array(
  Schema.Struct({
    tag_name: Schema.String,
    draft: Schema.Boolean,
    prerelease: Schema.Boolean,
    assets: Schema.Array(Schema.Struct({ name: Schema.String })),
  })
);

const decodeReleases = Schema.decodeUnknownSync(Releases);

const api = "https://api.github.com/repos/luxdotdev/polaris/releases";

const download = "https://github.com/luxdotdev/polaris/releases/download";

const stable = /^v?((0|[1-9]\d*)\.(0|[1-9]\d*))\.(0|[1-9]\d*)$/;

const minor = /^(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

type Release = { tag: string; line: string; patch: number };

type Fetch = (
  url: string,
  init: RequestInit & {
    next?: { revalidate: number | false };
  }
) => Promise<Response>;

export class DocsVersionError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly fix: string
  ) {
    super(message);
  }
}

async function readReleases(fetcher: Fetch): Promise<Release[]> {
  const result: Release[] = [];
  const signal = AbortSignal.timeout(10_000);

  for (let page = 1; page <= 20; page++) {
    const response = await fetcher(`${api}?per_page=100&page=${page}`, {
      headers: { Accept: "application/vnd.github+json" },
      next: { revalidate: 300 },
      signal,
    });

    if (!response.ok) throw new Error(`GitHub Releases returned ${response.status}`);
    const releases = decodeReleases(await response.json());

    for (const release of releases) {
      const match = stable.exec(release.tag_name);

      if (!match || release.draft || release.prerelease) continue;

      if (!release.assets.some((asset) => asset.name === "docs-bundle.json")) continue;
      result.push({ tag: release.tag_name, line: match[1]!, patch: Number(match[4]) });
    }

    if (releases.length < 100) return result;
  }

  throw new Error("GitHub Releases exceeded the pagination limit");
}

/** Release discovery refreshes every five minutes; bundle bytes are immutable per tag. */
export function createBundleResolver(options: {
  latest: () => Promise<DocsBundle>;
  fetch?: Fetch;
  now?: () => number;
}) {
  const fetcher = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  let catalog: { expires: number; value: Promise<Release[]> } | undefined;
  const bundles = new Map<string, Promise<DocsBundle>>();

  function releases() {
    if (!catalog || catalog.expires <= now()) {
      const value = readReleases(fetcher);
      catalog = { expires: now() + 300_000, value };
      void value.catch(() => {
        if (catalog?.value === value) catalog = undefined;
      });
    }

    return catalog.value;
  }

  function archived(release: Release) {
    const cached = bundles.get(release.tag);

    if (cached) return cached;

    const value = (async () => {
      const response = await fetcher(`${download}/${release.tag}/docs-bundle.json`, {
        cache: "force-cache",
        next: { revalidate: false },
        signal: AbortSignal.timeout(10_000),
      });

      if (!response.ok) throw new Error(`Docs bundle returned ${response.status}`);
      const bundle = loadBundle(await response.text());

      if (bundle.version !== release.tag.replace(/^v/, ""))
        throw new Error("Docs bundle version does not match its release tag");

      return bundle;
    })();

    // Bound hydrated indexes in each warm function; Next retains the downloaded bytes by tag.
    if (bundles.size >= 8) bundles.delete(bundles.keys().next().value!);
    bundles.set(release.tag, value);
    void value.catch(() => {
      if (bundles.get(release.tag) === value) bundles.delete(release.tag);
    });

    return value;
  }

  return async (version?: string): Promise<DocsBundle> => {
    const latest = await options.latest();
    const currentLine = stable.exec(latest.version)?.[1];

    if (version === undefined || version === "latest" || version === currentLine) return latest;

    try {
      const available = await releases();
      const lines = [...new Set(available.map((release) => release.line))].sort();

      const release = minor.test(version)
        ? available
            .filter((entry) => entry.line === version)
            .toSorted((a, b) => b.patch - a.patch)[0]
        : undefined;

      if (!release)
        throw new DocsVersionError(
          "E-DOCS-VERSION",
          `No docs bundle is available for version ${version.slice(0, 80)}.`,
          `Use version: "latest"${currentLine ? ` (current line ${currentLine})` : ""}, or an available minor line: ${lines.join(", ") || "none yet"}.`
        );

      return await archived(release);
    } catch (error) {
      if (error instanceof DocsVersionError) throw error;
      throw new DocsVersionError(
        "E-DOCS-UNAVAILABLE",
        "Release docs could not be loaded.",
        "Retry shortly, or omit version to use the site’s latest docs."
      );
    }
  };
}
