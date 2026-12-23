import { AI_CATALOG_TYPE, aiCatalog, discoveryResponse } from "../../../lib/agents/mcp-discovery";

const handler = (request: Request) => discoveryResponse(request, AI_CATALOG_TYPE, aiCatalog());

export { handler as GET, handler as OPTIONS };
