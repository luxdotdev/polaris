/**
 * Every address and redirect rule against a real HTTPS server on this machine. DNS answers are
 * the test's; a public answer is dialled at the server, so a refused one must never reach it.
 */
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { ServerResponse } from "node:http";
import { siteGet, type SiteNetworkOptions, Unreachable } from "./network.ts";
import { type Sites, startSites } from "./sites.testing.ts";

const PUBLIC = "93.184.215.14";

const ICON = { accept: "image/png", maxBytes: 100, past: "refuse" } as const;

let sites: Sites;

let answer: (url: URL, response: ServerResponse) => void;

let asked = 0;

const dns = new Map<string, ReadonlyArray<string>>();

beforeAll(async () => {
  sites = await startSites(["a.example", "b.example", "*.a.example"], (url, response) =>
    answer(url, response)
  );
});

afterAll(() => sites.close());

beforeEach(() => {
  asked = sites.asked.length;
  dns.clear();
  dns.set("a.example", [PUBLIC]).set("b.example", [PUBLIC]).set("inside.a.example", ["10.0.0.7"]);
  answer = (_, response) => void response.end("icon");
});

const seen = () => sites.asked.slice(asked).map(({ url }) => url);

const network = (over: Partial<SiteNetworkOptions> = {}): SiteNetworkOptions => ({
  resolve: async (hostname) =>
    (dns.get(hostname) ?? []).map((address) => ({
      address,
      family: address.includes(":") ? 6 : 4,
    })),
  direct: async () => true,
  standIn: { port: sites.port, ca: sites.ca },
  ...over,
});

const get = (
  url: string,
  options: Parameters<ReturnType<typeof siteGet>>[1] = ICON,
  over: Partial<SiteNetworkOptions> = {},
  signal = new AbortController().signal
) => siteGet(network(over))(new URL(url), options, signal);

const textOf = (reply: Awaited<ReturnType<typeof get>>) =>
  reply === null ? null : new TextDecoder().decode(reply.bytes);

/** Redirects by path; anything else answers "icon". */
const redirecting = (to: Record<string, string>) => {
  answer = (url, response) => {
    const location = to[url.pathname];

    if (location === undefined) response.end("icon");
    else response.writeHead(302, { Location: location, "Set-Cookie": "id=1" }).end();
  };
};

test("gets a public site, with no cookie, referrer or anything that names Polaris", async () => {
  redirecting({ "/favicon.ico": "/i.png" });

  expect(textOf(await get("https://a.example/favicon.ico"))).toBe("icon");
  expect(seen()).toEqual(["https://a.example/favicon.ico", "https://a.example/i.png"]);

  for (const { headers } of sites.asked.slice(asked)) {
    expect(Object.keys(headers).sort()).toEqual(["accept", "connection", "host", "user-agent"]);
    expect(headers["user-agent"]).toBe("Mozilla/5.0");
  }
});

test.each([
  ["loopback", ["127.0.0.1"]],
  ["private", ["192.168.1.1"]],
  ["CGNAT", ["100.64.0.1"]],
  ["link-local", ["169.254.169.254"]],
  ["unique-local", ["fd00::1"]],
  ["mapped IPv6", ["::ffff:127.0.0.1"]],
  ["one private answer among public ones", [PUBLIC, "10.0.0.1"]],
  ["no", []],
])("a name with %s address is never connected to", async (_, addresses) => {
  dns.set("a.example", addresses);

  await Promise.resolve(expect(get("https://a.example/")).rejects.toThrow(Unreachable));
  expect(seen()).toEqual([]);
});

test.each([
  ["to a name with a private address", "https://inside.a.example/", "rejects"],
  ["to http", "http://b.example/", "null"],
  ["to another port", "https://b.example:8443/", "null"],
  ["to an IP address", "https://127.0.0.1/", "null"],
  ["to a public IP address", `https://${PUBLIC}/`, "null"],
  ["to a local name", "https://nas.local/", "null"],
  ["with credentials", "https://u:p@b.example/", "null"],
])("a redirect %s stops there", async (_, location, outcome) => {
  redirecting({ "/": location });
  const reply = get("https://a.example/");

  if (outcome === "rejects")
    await Promise.resolve(expect(reply).rejects.toThrow("inside.a.example isn't a public site"));
  else expect(await reply).toBeNull();
  expect(seen()).toEqual(["https://a.example/"]);
});

test("DNS that switches after the first answer is checked again at the redirect", async () => {
  redirecting({ "/": "/again" });
  const answers = [PUBLIC, "127.0.0.1"];

  const rebinding = get("https://a.example/", ICON, {
    resolve: async () => [{ address: answers.shift() ?? "127.0.0.1", family: 4 }],
  });

  await Promise.resolve(expect(rebinding).rejects.toThrow(Unreachable));
  expect(seen()).toEqual(["https://a.example/"]);
});

test("connects to the address that was checked: DNS is asked once a hop", async () => {
  let lookups = 0;

  await get("https://a.example/", ICON, {
    resolve: async () => {
      lookups++;

      return [{ address: PUBLIC, family: 4 }];
    },
  });
  expect(lookups).toBe(1);
});

test("three redirects are followed, a fourth isn't", async () => {
  redirecting({ "/1": "/2", "/2": "/3", "/3": "/4", "/0": "/1" });

  expect(textOf(await get("https://a.example/1"))).toBe("icon");
  asked = sites.asked.length;
  expect(await get("https://a.example/0")).toBeNull();
  expect(seen()).toHaveLength(4);
});

test("a reply past the cap is refused while it streams, or kept up to it", async () => {
  // Never ends: only a reader that stops at the cap gets an answer.
  answer = (_, response) => void response.write("x".repeat(150));

  expect(await get("https://a.example/")).toBeNull();
  expect(textOf(await get("https://a.example/", { ...ICON, past: "keep" }))).toBe("x".repeat(100));
});

test("a certificate for another name is refused", async () => {
  dns.set("other.example", [PUBLIC]);

  await Promise.resolve(expect(get("https://other.example/")).rejects.toThrow());
  expect(seen()).toEqual([]);
});

test("a site the system reaches through a proxy isn't asked", async () => {
  await Promise.resolve(
    expect(get("https://a.example/", ICON, { direct: async () => false })).rejects.toThrow("proxy")
  );
  expect(seen()).toEqual([]);
});

test("a missing icon is an answer; an overloaded or silent site is unreachable", async () => {
  answer = (_, response) => void response.writeHead(404).end("no");
  expect(await get("https://a.example/")).toBeNull();

  answer = (_, response) => void response.writeHead(503).end();
  await Promise.resolve(expect(get("https://a.example/")).rejects.toThrow(Unreachable));

  const abort = new AbortController();

  answer = () => abort.abort();
  await Promise.resolve(
    expect(get("https://a.example/", ICON, {}, abort.signal)).rejects.toThrow()
  );
});
