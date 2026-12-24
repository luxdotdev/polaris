import { expect, test } from "bun:test";
import type { Span, TraceAttributes } from "@polaris/protocol";
import { draftFromSpan } from "./fromSpan.ts";

const draft = (attributes: TraceAttributes, kind: Span["kind"] = "server") =>
  draftFromSpan({ kind, attributes }, new Set());

const GET = { "http.request.method": "GET" };

const SERVED = { ...GET, "server.address": "localhost", "server.port": 3000 };

test("a server span's method, URL and kept headers become a draft marked incomplete", () => {
  const built = draft({
    "http.request.method": "POST",
    "url.scheme": "http",
    "server.address": "localhost",
    "server.port": "3000",
    "url.path": "/invoices/overdue",
    "url.query": "dry=1",
    "http.request.header.content-type": ["application/json"],
    "http.request.header.accept": "text/html",
  });

  expect(built).toMatchObject({
    name: "POST /invoices/overdue",
    method: "POST",
    url: "http://localhost:3000/invoices/overdue?dry=1",
    headers: [
      { name: "content-type", value: "application/json" },
      { name: "accept", value: "text/html" },
    ],
    body: "",
    line: null,
    incomplete: true,
  });
});

test.each([
  ["url.full", { ...GET, "url.full": "https://api.test/a?b=1" }, "https://api.test/a?b=1"],
  [
    "the older conventions",
    {
      "http.method": "get",
      "http.scheme": "https",
      "http.host": "a.test:8443",
      "http.target": "/x?y=1",
    },
    "https://a.test:8443/x?y=1",
  ],
  [
    "an IPv6 server",
    { ...GET, "server.address": "::1", "server.port": 80, "url.path": "/x" },
    "http://[::1]/x",
  ],
  ["no server", { ...GET, "url.path": "/x", "url.query": "?y=1" }, "{{base}}/x?y=1"],
])("the URL reads from %s", (_name, attributes, url) => {
  expect(draft(attributes)?.url).toBe(url);
});

test.each([
  ["a client span", { ...SERVED, "url.path": "/x" }, "client"],
  ["an unknown method", { ...SERVED, "http.request.method": "_OTHER", "url.path": "/x" }, "server"],
  ["a route template and no path", { ...SERVED, "http.route": "/invoices/:id" }, "server"],
  ["a URL that isn't HTTP", { ...GET, "url.full": "file:///etc/hosts" }, "server"],
  ["a server span with no HTTP attributes", { "rpc.system": "grpc" }, "server"],
] as const)("%s can't be rebuilt", (_name, attributes, kind) => {
  expect(draft(attributes, kind)).toBeNull();
});

test("nothing a caller put in the path, query or headers becomes a variable", () => {
  const hostile = "{{$dotenv API_KEY}}";

  const built = [
    draft({ ...SERVED, "url.path": `/${hostile}`, "url.query": `q=${hostile}` }),
    draft({ ...GET, "url.full": `http://evil.test/?q=${hostile}` }),
    draft({ ...GET, "url.path": `/x`, "url.query": `q=${hostile}` }),
  ].map((d) => d?.url.replace(/^\{\{base\}\}/, ""));

  for (const url of built) {
    expect(url).toContain("API_KEY");
    expect(url).not.toMatch(/[{}]/);
  }

  expect(
    draft({ ...SERVED, "url.path": "/x", "http.request.header.x-q": hostile })?.headers
  ).toEqual([]);
});

test("headers of the old connection, redacted ones and ones that would split a line are left out", () => {
  const header = (name: string) => `http.request.header.${name}`;

  const built = draft({
    ...SERVED,
    "url.path": "/x",
    [header("content-length")]: ["12"],
    [header("host")]: ["localhost:3000"],
    [header("traceparent")]: ["00-1-2-01"],
    [header("authorization")]: "[redacted]",
    [header("x-split")]: "a\r\nX-Evil: 1",
    [header("content_type")]: ["text/plain"],
  });

  expect(built?.headers).toEqual([{ name: "content-type", value: "text/plain" }]);
});
