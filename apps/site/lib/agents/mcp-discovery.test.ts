import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import { GET as catalogGet } from "../../app/.well-known/ai-catalog.json/route";
import { POST as docsPost } from "../../app/docs/mcp/route";
import { GET as cardGet, OPTIONS as cardOptions } from "../../app/docs/mcp/server-card/route";
import { apiCatalog } from "./api-catalog";
import { llmsTxt } from "./content";
import { AI_CATALOG_PATH, serverCard } from "./mcp-discovery";

const origin = "https://polaris.lux.dev";

const request = (path: string, init?: RequestInit) => new Request(`${origin}${path}`, init);

const card = serverCard();

const Catalog = Schema.Struct({
  entries: Schema.Array(Schema.Struct({ url: Schema.String, type: Schema.String })),
});

const Card = Schema.Struct({ remotes: Schema.Array(Schema.Struct({ url: Schema.String })) });

describe("Docs MCP Server discovery", () => {
  test("the AI Catalog leads to a card that names the endpoint", async () => {
    const catalog = Schema.decodeUnknownSync(Catalog)(
      await catalogGet(request(AI_CATALOG_PATH)).json()
    );

    const entry = catalog.entries[0]!;

    expect(entry.url).toBe(`${origin}/docs/mcp/server-card`);

    const response = cardGet(request("/docs/mcp/server-card"));

    expect(response.headers.get("content-type")).toBe(entry.type);
    const served = Schema.decodeUnknownSync(Card)(await response.json());

    expect(served.remotes[0]?.url).toBe(`${origin}/docs/mcp`);
  });

  // The limits of the v1 server card schema.
  test("the card's name and description fit the schema", () => {
    expect(card.name).toMatch(/^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/);
    expect(card.description.length).toBeLessThanOrEqual(100);
  });

  test.each(card.remotes[0]!.supportedProtocolVersions)(
    "the endpoint speaks protocol %s with the card's version",
    async (protocolVersion) => {
      const response = await docsPost(
        request("/docs/mcp", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: { protocolVersion, capabilities: {}, clientInfo: { name: "t", version: "1" } },
          }),
        })
      );

      expect(await response.json()).toMatchObject({
        result: { protocolVersion, serverInfo: { name: card.title, version: card.version } },
      });
    }
  );

  test("a browser can preflight and revalidate the card", () => {
    const preflight = cardOptions(request("/docs/mcp/server-card", { method: "OPTIONS" }));
    const etag = preflight.headers.get("etag")!;

    expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
    expect(preflight.headers.get("access-control-allow-headers")).toContain("If-None-Match");

    const again = cardGet(request("/docs/mcp/server-card", { headers: { "If-None-Match": etag } }));

    expect(again.status).toBe(304);
  });

  test.each([
    ["a weakened tag", (etag: string) => `W/${etag}`, 304],
    ["a list holding it", (etag: string) => `"a,b", W/${etag} , "c"`, 304],
    ["any", () => "*", 304],
    ["other tags", () => `"other", W/"another"`, 200],
    ["a tag quoting it unfinished", (etag: string) => etag.slice(0, -2), 200],
  ])("If-None-Match with %s", async (_name, header, status) => {
    const etag = cardGet(request("/docs/mcp/server-card")).headers.get("etag")!;

    const response = cardGet(
      request("/docs/mcp/server-card", { headers: { "If-None-Match": header(etag) } })
    );

    expect(response.status).toBe(status);
    expect(response.headers.get("etag")).toBe(etag);
  });

  test("llms.txt and the API catalog link it", () => {
    expect(llmsTxt()).toContain(`${origin}${AI_CATALOG_PATH}`);

    const hrefs = apiCatalog().linkset.flatMap((entry) => entry["service-desc"]);

    expect(hrefs.map((link) => link.href)).toContain(`${origin}/docs/mcp/server-card`);
  });
});
