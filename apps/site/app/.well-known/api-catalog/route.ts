import { apiCatalogResponse } from "../../../lib/agents/api-catalog";

export const dynamic = "force-static";

export const GET = () => apiCatalogResponse("GET");

export const HEAD = () => apiCatalogResponse("HEAD");
