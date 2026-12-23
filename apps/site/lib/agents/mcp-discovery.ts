/**
 * How agents find the Docs MCP Server: its server card (SEP-2127, at `<endpoint>/server-card`)
 * and the AI Catalog (`/.well-known/ai-catalog.json`) that points at the card.
 */
import { createHash } from "node:crypto";
import { SUPPORTED_PROTOCOL_VERSIONS } from "@modelcontextprotocol/sdk/types.js";
import { site } from "../../components/links";
import { DOCS_MCP_PATH, DOCS_SERVER_INFO } from "../docs-mcp/identity";

export const SERVER_CARD_PATH = `${DOCS_MCP_PATH}/server-card`;

export const AI_CATALOG_PATH = "/.well-known/ai-catalog.json";

export const SERVER_CARD_TYPE = "application/mcp-server-card+json";

export const AI_CATALOG_TYPE = "application/ai-catalog+json";

export function serverCard() {
  return {
    $schema: "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json",
    name: "dev.lux.polaris/docs",
    version: DOCS_SERVER_INFO.version,
    title: DOCS_SERVER_INFO.name,
    description: "Search and read the Polaris docs. Public and read-only.",
    websiteUrl: `${site.origin}/docs/mcp-reference#docs-mcp-server`,
    remotes: [
      {
        type: "streamable-http",
        url: `${site.origin}${DOCS_MCP_PATH}`,
        supportedProtocolVersions: SUPPORTED_PROTOCOL_VERSIONS,
      },
    ],
  };
}

export function aiCatalog() {
  return {
    specVersion: "0.9",
    entries: [
      {
        identifier: "urn:air:polaris.lux.dev:docs:mcp",
        type: SERVER_CARD_TYPE,
        url: `${site.origin}${SERVER_CARD_PATH}`,
        displayName: DOCS_SERVER_INFO.name,
      },
    ],
  };
}

type Discovery = ReturnType<typeof serverCard> | ReturnType<typeof aiCatalog>;

const opaque = (tag: string) => tag.replace(/^W\//, "");

/** `If-None-Match` (RFC 9110, 13.1.2): `*`, or a listed tag equal by the weak comparison. */
const matches = (header: string | null, etag: string) =>
  header !== null &&
  (header.trim() === "*" ||
    (header.match(/(?:W\/)?"[^"]*"/g) ?? []).some((tag) => opaque(tag) === opaque(etag)));

/** A public discovery document: readable cross-origin, cached an hour, revalidated by ETag. */
export function discoveryResponse(request: Request, type: string, document: Discovery): Response {
  const body = JSON.stringify(document);
  const etag = `"${createHash("sha256").update(body).digest("base64url")}"`;

  const headers = {
    "Content-Type": type,
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET",
    "Access-Control-Allow-Headers": "Content-Type, If-None-Match",
    "Access-Control-Expose-Headers": "ETag",
    "Cache-Control": "public, max-age=3600",
    ETag: etag,
  };

  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });

  return matches(request.headers.get("if-none-match"), etag)
    ? new Response(null, { status: 304, headers })
    : new Response(body, { headers });
}
