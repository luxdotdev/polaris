import { openApiDocument } from "../../lib/agents/openapi";

// The site's public endpoints as OpenAPI 3.1; /.well-known/api-catalog and llms.txt link here.
export const dynamic = "force-static";

export function GET() {
  return Response.json(openApiDocument(), {
    headers: { "Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=3600" },
  });
}
