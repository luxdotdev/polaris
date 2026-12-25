/**
 * What a sources pill counts and its popover lists (DESIGN.md, Sources pill): each distinct page
 * once, under the first call that found it. The pill, the header and the rows all read one
 * `SourceList`, so they can't disagree.
 */
import type { Source } from "./index.ts";

export interface SourcePage {
  /** What makes two addresses the same page (`pageKey`). */
  readonly key: string;
  readonly title: string;
  /** The address as the agent had it: what a click opens, and the row's tooltip. */
  readonly url: string;
  /** The site without `www.`; empty when the address isn't a web page. */
  readonly domain: string;
  /** The row's second line; empty when it would only repeat the title. */
  readonly detail: string;
  /** The name its favicon is asked from; null when there is no site to ask. */
  readonly iconHost: string | null;
  /** The agent fetched the page itself, beyond seeing it in a search's results. */
  readonly fetched: boolean;
}

export type SourceGroup =
  | { readonly kind: "fetched"; readonly id: string; readonly pages: ReadonlyArray<SourcePage> }
  | {
      readonly kind: "search";
      readonly id: string;
      readonly query: string;
      readonly pages: ReadonlyArray<SourcePage>;
      /** It returned links, all of them listed under earlier calls. */
      readonly repeats: boolean;
    };

export interface SourceList {
  readonly groups: ReadonlyArray<SourceGroup>;
  /** Pages listed or, when no call gave one, the searches. */
  readonly count: number;
  readonly noun: "source" | "search";
  /** One page per site, in the order the list names them: the pill's icons. */
  readonly sites: ReadonlyArray<SourcePage>;
}

/** Query parameters that say where a visitor came from, never which page. */
const TRACKING =
  /^(?:utm_.+|gclid|gbraid|wbraid|dclid|fbclid|msclkid|yclid|igshid|srsltid|mc_cid|mc_eid|_hsenc|_hsmi)$/i;

const webAddress = (url: string): URL | null => {
  const parsed = URL.parse(url);

  return parsed !== null && /^https?:$/.test(parsed.protocol) ? parsed : null;
};

const siteOf = (url: URL) => url.host.replace(/^www\./, "");

/** The path and query that name a page: no closing slash, no tracking parameters. */
const placeOf = (url: URL) => {
  const query = url.search
    .slice(1)
    .split("&")
    .filter((pair) => pair !== "" && !TRACKING.test(pair.split("=")[0] ?? ""))
    .join("&");

  return url.pathname.replace(/\/+$/, "") + (query === "" ? "" : `?${query}`);
};

/** The same for two addresses of one page, whatever their scheme, `www.`, fragment or tracking. */
export const pageKey = (url: string): string => {
  const parsed = webAddress(url);

  return parsed === null ? url.trim() : siteOf(parsed) + placeOf(parsed);
};

interface Found {
  readonly url: string;
  /** Null when only the address is known (a fetch). */
  readonly title: string | null;
}

const pageOf = ({ url, title }: Found, fetched: boolean): SourcePage => {
  const key = pageKey(url);
  const parsed = webAddress(url);

  if (parsed === null)
    return { key, url, domain: "", iconHost: null, fetched, title: title ?? key, detail: "" };
  const domain = siteOf(parsed);

  return {
    key,
    url,
    domain,
    fetched,
    title: title ?? domain,
    detail: title === null ? placeOf(parsed) : key,
    iconHost: parsed.port === "" ? parsed.hostname : null,
  };
};

const foundBy = (source: Source): ReadonlyArray<Found> =>
  source.kind === "fetch"
    ? [{ url: source.url, title: null }]
    : source.links.map(({ url, title, domain }) => ({
        url,
        title: title === domain ? null : title,
      }));

/** Every page by its key: whether any call fetched it, and the first title any search gave it. */
const known = (sources: ReadonlyArray<Source>) => {
  const fetched = new Set<string>();
  const titles = new Map<string, string>();

  for (const source of sources)
    for (const { url, title } of foundBy(source)) {
      const key = pageKey(url);

      if (source.kind === "fetch") fetched.add(key);

      if (title !== null && !titles.has(key)) titles.set(key, title);
    }

  return { fetched, titles };
};

const sitesOf = (pages: ReadonlyArray<SourcePage>) => {
  const sites = new Map<string, SourcePage>();

  for (const page of pages) if (!sites.has(page.domain)) sites.set(page.domain, page);

  return [...sites.values()];
};

/** Fetches in a row share a group; a search starts its own, under its query. */
const withPages = (
  groups: Array<SourceGroup>,
  source: Source,
  pages: ReadonlyArray<SourcePage>
) => {
  if (source.kind === "search") {
    const repeats = pages.length === 0 && source.links.length > 0;

    groups.push({ kind: "search", id: source.id, query: source.query, pages, repeats });

    return;
  }

  if (pages.length === 0) return;
  const last = groups.at(-1);

  if (last?.kind === "fetched")
    groups[groups.length - 1] = { ...last, pages: [...last.pages, ...pages] };
  else groups.push({ kind: "fetched", id: source.id, pages });
};

export const sourceList = (sources: ReadonlyArray<Source>): SourceList => {
  const { fetched, titles } = known(sources);
  const listed = new Map<string, SourcePage>();
  const groups: Array<SourceGroup> = [];

  for (const source of sources) {
    const pages: Array<SourcePage> = [];

    for (const { url } of foundBy(source)) {
      const key = pageKey(url);

      if (listed.has(key)) continue;
      const page = pageOf({ url, title: titles.get(key) ?? null }, fetched.has(key));

      listed.set(key, page);
      pages.push(page);
    }

    withPages(groups, source, pages);
  }

  return {
    groups,
    count: listed.size === 0 ? groups.length : listed.size,
    noun: listed.size === 0 ? "search" : "source",
    sites: sitesOf([...listed.values()]),
  };
};

/** The pill's label: "1 source", "3 sources"; "3 searches" when no search gave a link. */
export const sourcesLabel = ({ count, noun }: Pick<SourceList, "count" | "noun">): string => {
  if (count === 1) return `1 ${noun}`;

  return `${count} ${noun === "source" ? "sources" : "searches"}`;
};
