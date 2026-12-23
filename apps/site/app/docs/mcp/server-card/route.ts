import {
  discoveryResponse,
  SERVER_CARD_TYPE,
  serverCard,
} from "../../../../lib/agents/mcp-discovery";

const handler = (request: Request) => discoveryResponse(request, SERVER_CARD_TYPE, serverCard());

export { handler as GET, handler as OPTIONS };
