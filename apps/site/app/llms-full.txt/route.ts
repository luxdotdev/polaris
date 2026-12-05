import { llmsFullTxt, textResponse } from "../../lib/agents";

export const dynamic = "force-static";

export async function GET() {
  return textResponse(await llmsFullTxt());
}
