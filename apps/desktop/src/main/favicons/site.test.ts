import { expect, test } from "bun:test";
import { iconLinks } from "./links.ts";
import type { SiteGet } from "./network.ts";
import { siteIcon } from "./site.ts";

const PAGE = new URL("https://a.example/docs/");

const hrefs = (html: string) => iconLinks(html, PAGE).map(({ href }) => href);

test("iconLinks reads each way a page may write one, resolved against the page", () => {
  expect(hrefs(`<link rel="shortcut icon" href="/i.png?a=1&amp;b=2">`)).toEqual([
    "https://a.example/i.png?a=1&b=2",
  ]);
  expect(hrefs(`<LINK REL=icon HREF=i.png />`)).toEqual(["https://a.example/docs/i.png"]);
  expect(hrefs(`<link\n href='//cdn.a.example/i.ico'\n rel='icon'>`)).toEqual([
    "https://cdn.a.example/i.ico",
  ]);
});

test("iconLinks leaves out SVG, other links and addresses that may not be asked", () => {
  expect(
    hrefs(`
      <link rel="icon" type="image/svg+xml" href="/a">
      <link rel="icon" href="/a.svg?v=2">
      <link rel="stylesheet" href="/a.png">
      <link rel="mask-icon" href="/b.png">
      <link rel="icon" href="http://a.example/c.png">
      <link rel="icon" href="https://10.0.0.1/d.png">
      <link rel="icon" href="data:image/png;base64,AAAA">
      <link rel="icon">`)
  ).toEqual([]);
});

test("iconLinks puts the size nearest 32px and above first, and gives two at most", () => {
  const link = (size: number) => `<link rel="icon" sizes="${size}x${size}" href="/${size}.png">`;

  expect(hrefs([16, 192, 32, 48].map(link).join(""))).toEqual([
    "https://a.example/32.png",
    "https://a.example/48.png",
  ]);
  expect(hrefs([16, 24].map(link).join(""))[0]).toBe("https://a.example/24.png");
});

/** A 1px black bitmap as an `.ico`, which needs no codec to decode. */
const BLACK = Uint8Array.from([
  0, 0, 1, 0, 1, 0, 1, 1, 0, 0, 1, 0, 32, 0, 48, 0, 0, 0, 22, 0, 0, 0, 40, 0, 0, 0, 1, 0, 0, 0, 2,
  0, 0, 0, 1, 0, 32, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 255, 0, 0, 0, 0,
]);

const asks = async (replies: Record<string, Uint8Array | string>) => {
  const asked: Array<string> = [];

  const get: SiteGet = async (url) => {
    asked.push(url.href);
    const reply = replies[url.href];

    return reply === undefined ? null : { url, bytes: Buffer.from(reply) };
  };

  const icon = await siteIcon(get, { decode: () => null, encode: () => BLACK })(
    "a.example",
    new AbortController().signal
  );

  return { asked, icon };
};

test("a site with /favicon.ico is asked for nothing else", async () => {
  const { asked, icon } = await asks({ "https://a.example/favicon.ico": BLACK });

  expect(icon?.tone).toBe("dark");
  expect(asked).toEqual(["https://a.example/favicon.ico"]);
});

test("a page served as /favicon.ico is no icon: the front page's links are next, in turn", async () => {
  const { asked, icon } = await asks({
    "https://a.example/favicon.ico": "<html>",
    "https://a.example/": `<link rel=icon sizes=32x32 href=/bad.png><link rel=icon href=/good.ico>`,
    "https://a.example/bad.png": "nope",
    "https://a.example/good.ico": BLACK,
  });

  expect(icon?.tone).toBe("dark");
  expect(asked).toEqual([
    "https://a.example/favicon.ico",
    "https://a.example/",
    "https://a.example/bad.png",
    "https://a.example/good.ico",
  ]);
});

test("a site that names no icon has none, and no other site is asked", async () => {
  const { asked, icon } = await asks({ "https://a.example/": "<title>A</title>" });

  expect(icon).toBeNull();
  expect(asked).toEqual(["https://a.example/favicon.ico", "https://a.example/"]);
});
