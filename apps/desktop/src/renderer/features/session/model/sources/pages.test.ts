import { expect, test } from "bun:test";
import { type Source, sourceList, type SourceLink, sourcesLabel } from "./index.ts";

const fetched = (url: string, id = url): Source => ({ kind: "fetch", id, url, domain: "" });

const search = (id: string, ...links: ReadonlyArray<readonly [string, string]>): Source => ({
  kind: "search",
  id,
  query: id,
  links: links.map(([title, url]): SourceLink => ({ title, url, domain: "" })),
});

const rows = (...sources: ReadonlyArray<Source>) =>
  sourceList(sources).groups.flatMap(({ pages }) => pages);

test("a row says its title, then the site and path, without repeating either", () => {
  expect(
    rows(search("q", ["Terminal docs", "https://www.bun.example/docs/terminal/?utm_source=x#y"]))[0]
  ).toMatchObject({
    title: "Terminal docs",
    detail: "bun.example/docs/terminal",
    url: "https://www.bun.example/docs/terminal/?utm_source=x#y",
    iconHost: "www.bun.example",
  });
  expect(rows(fetched("https://bun.example/docs?v=1"))[0]).toMatchObject({
    title: "bun.example",
    detail: "/docs?v=1",
  });
  expect(rows(fetched("https://bun.example/"))[0]).toMatchObject({
    title: "bun.example",
    detail: "",
  });
});

test("a page keeps the title a later search gives it, under the call that found it first", () => {
  const list = sourceList([
    fetched("https://a.example/x"),
    search("q", ["The X page", "https://a.example/x/"]),
  ]);

  expect(list.groups).toMatchObject([
    { kind: "fetched", pages: [{ title: "The X page" }] },
    { kind: "search", pages: [], repeats: true },
  ]);
  expect(sourcesLabel(list)).toBe("1 source");
});

test("searches without links count as searches only when nothing else is listed", () => {
  expect(sourcesLabel(sourceList([search("q")]))).toBe("1 search");
  expect(sourcesLabel(sourceList([search("q"), search("r"), search("s")]))).toBe("3 searches");
  expect(sourcesLabel(sourceList([search("q"), fetched("https://a.example/")]))).toBe("1 source");
  expect(sourceList([search("q")]).groups).toMatchObject([{ query: "q", repeats: false }]);
});

test("the pill's sites are distinct, in the order the list names them", () => {
  const { sites } = sourceList([
    fetched("https://www.a.example/1"),
    fetched("https://a.example/2"),
    search("q", ["B", "https://b.example/"], ["A", "https://a.example/3"]),
  ]);

  expect(sites.map(({ domain }) => domain)).toEqual(["a.example", "b.example"]);
});

test("an address on its own port has no site to ask, and a string that is no address still lists", () => {
  expect(rows(fetched("http://localhost:3000/a"))[0]).toMatchObject({
    title: "localhost:3000",
    iconHost: null,
  });
  expect(rows(fetched("not a page"))[0]).toMatchObject({ title: "not a page", detail: "" });
});
