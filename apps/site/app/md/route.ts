import { homeMarkdown, markdownResponse } from "../../lib/agents";
import { site } from "../../components/links";

// The home page as Markdown: `/` with `Accept: text/markdown` and `/index.md` rewrite here.
export const dynamic = "force-static";

export function GET() {
  return markdownResponse(homeMarkdown(), { canonical: `${site.origin}/` });
}
