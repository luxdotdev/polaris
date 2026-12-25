import { expect } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { domainOf, type Source, sourceList, sourcesLabel } from "./index.ts";

const SITES = ["a.example", "b.example", "docs.a.example"] as const;

const PATHS = ["", "/x", "/x/y", "/x?id=1", "/x?id=2"] as const;

/** One page, and one of the ways an agent may write its address. */
const address = gen
  .tuple(
    gen.constantFrom(...SITES),
    gen.constantFrom(...PATHS),
    gen.constantFrom("https://", "http://", "https://www."),
    gen.constantFrom(false, true),
    gen.constantFrom("", "utm_source=feed", "gclid=1"),
    gen.constantFrom("", "#top")
  )
  .map(([site, path, scheme, slash, tracking, fragment]) => {
    const [place = "", query = ""] = path.split("?");
    const search = [query, tracking].filter((part) => part !== "").join("&");

    return {
      page: site + path,
      url: `${scheme}${site}${place}${slash ? "/" : ""}${search === "" ? "" : `?${search}`}${fragment}`,
    };
  });

interface Address {
  readonly page: string;
  readonly url: string;
}

interface Call {
  readonly kind: Source["kind"];
  readonly found: ReadonlyArray<Address>;
}

const call = gen.oneOf(
  address.map((found): Call => ({ kind: "fetch", found: [found] })),
  gen.array(address, { maxLength: 4 }).map((found): Call => ({ kind: "search", found }))
);

const sourceOf = ({ kind, found }: Call, n: number): Source => {
  const [first] = found;

  return kind === "fetch" && first !== undefined
    ? { kind, id: `c${n}`, url: first.url, domain: domainOf(first.url) }
    : {
        kind: "search",
        id: `c${n}`,
        query: `query ${n}`,
        links: found.map(({ url }) => ({ title: `At ${url}`, url, domain: domainOf(url) })),
      };
};

propTest(
  "the count is the rows listed, each page once, for any mix of calls",
  property(gen.array(call, { minLength: 1, maxLength: 6 }), (calls, cx) => {
    const list = sourceList(calls.map(sourceOf));
    const rows = list.groups.flatMap((group) => group.pages);
    const pages = new Set(calls.flatMap(({ found }) => found.map(({ page }) => page)));

    cx.collect(pages.size === 0 ? "searches only" : "pages");
    expect(rows.length, "one-row-per-page").toBe(pages.size);

    if (pages.size > 0) {
      expect(list.count, "count-is-rows").toBe(rows.length);
      expect(list.noun, "noun").toBe("source");
    } else {
      expect(list.count, "count-is-searches").toBe(calls.length);
      expect(list.noun, "noun-of-searches").toBe("search");
    }

    expect(Number.parseInt(sourcesLabel(list)), "label-is-count").toBe(list.count);
    expect(list.count, "never-zero").toBeGreaterThan(0);
  })
);

propTest(
  "every search keeps its heading, and a page is marked fetched exactly when a call fetched it",
  property(gen.array(call, { minLength: 1, maxLength: 6 }), (calls) => {
    const list = sourceList(calls.map(sourceOf));

    const searches = list.groups.filter((group) => group.kind === "search");

    expect(searches.length, "headings").toBe(calls.filter(({ kind }) => kind === "search").length);

    const fetched = new Set(
      calls.flatMap(({ kind, found }) => (kind === "fetch" ? found.map(({ page }) => page) : []))
    );

    expect(
      list.groups.flatMap(({ pages }) => pages).filter((page) => page.fetched).length,
      "fetched-pages"
    ).toBe(fetched.size);
  })
);
