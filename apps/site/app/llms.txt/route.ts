import { llmsTxt, textResponse } from "../../lib/agents";

export const dynamic = "force-static";

export function GET() {
  return textResponse(llmsTxt());
}
