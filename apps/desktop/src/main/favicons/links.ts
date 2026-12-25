/**
 * The icons a page's head names (`<link rel="icon">`), best first. A scan of the tags rather than
 * an HTML parser: a page it misreads costs only its icon.
 */
import { publicSiteUrl } from "./address.ts";

const LINK = /<link\b[^>]{0,2000}>/gi;

const ATTRIBUTE = /([a-z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi;

/** At most this many are worth asking for. */
const MAX_LINKS = 2;

const attributesOf = (tag: string) =>
  new Map(
    [...tag.matchAll(ATTRIBUTE)].map(([, name = "", double, single, bare]) => [
      name.toLowerCase(),
      (double ?? single ?? bare ?? "").replaceAll("&amp;", "&").trim(),
    ])
  );

/** Drawn at 16px, so 32px is ideal, larger is work, and smaller blurs. */
const rank = (sizes: string) => {
  const side = Number(/^(\d+)x\d+/i.exec(sizes)?.[1] ?? 0);

  if (side === 0) return 1000;

  return side >= 32 ? side : 2000 - side;
};

export const iconLinks = (html: string, page: URL): ReadonlyArray<URL> =>
  [...html.matchAll(LINK)]
    .flatMap(([tag]) => {
      const attributes = attributesOf(tag);
      const rel = (attributes.get("rel") ?? "").toLowerCase().split(/\s+/);
      const href = attributes.get("href") ?? "";
      const svg = attributes.get("type") === "image/svg+xml" || /\.svg(?:[?#]|$)/i.test(href);
      const wanted = href !== "" && !svg && rel.includes("icon");
      const url = wanted ? publicSiteUrl(href, page.href) : null;

      return url === null ? [] : [{ url, rank: rank(attributes.get("sizes") ?? "") }];
    })
    .sort((a, b) => a.rank - b.rank)
    .slice(0, MAX_LINKS)
    .map(({ url }) => url);
