/** The API catalog (RFC 9727): a linkset (RFC 9264) pointing at the OpenAPI document and the docs. */
import { site } from "../../components/links";
import { DOCS_MCP_PATH } from "../docs-mcp/identity";
import { SERVER_CARD_PATH, SERVER_CARD_TYPE } from "./mcp-discovery";

export const API_CATALOG_PATH = "/.well-known/api-catalog";

export const API_CATALOG_TYPE =
  'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"';

/** The `Link` header that points any response at the catalog. */
export const apiCatalogLink = `<${API_CATALOG_PATH}>; rel="api-catalog"`;

export function apiCatalog() {
  return {
    linkset: [
      {
        anchor: `${site.origin}/api`,
        "service-desc": [
          { href: `${site.origin}/openapi.json`, type: "application/vnd.oai.openapi+json" },
        ],
        "service-doc": [{ href: `${site.origin}/docs`, type: "text/html" }],
        "service-meta": [{ href: `${site.origin}/llms.txt`, type: "text/plain" }],
      },
      {
        anchor: `${site.origin}${DOCS_MCP_PATH}`,
        "service-desc": [{ href: `${site.origin}${SERVER_CARD_PATH}`, type: SERVER_CARD_TYPE }],
        "service-doc": [{ href: `${site.origin}/docs/mcp-reference`, type: "text/html" }],
      },
    ],
  };
}

/** The catalog response; HEAD sends the same headers with no body. */
export function apiCatalogResponse(method: "GET" | "HEAD"): Response {
  const headers = {
    "Content-Type": API_CATALOG_TYPE,
    Link: apiCatalogLink,
    "Access-Control-Allow-Origin": "*",
    "Cache-Control": "public, max-age=3600",
  };

  return new Response(method === "HEAD" ? null : JSON.stringify(apiCatalog()), { headers });
}
