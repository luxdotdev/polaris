import { markdownResponse, notFoundMarkdown } from "../../../lib/agents";

// Any missing page requested with `Accept: text/markdown` falls back to here.
export function GET() {
  return markdownResponse(notFoundMarkdown(), { status: 404 });
}
