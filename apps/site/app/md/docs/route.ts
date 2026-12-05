import { docsIndexMarkdown, markdownResponse } from "../../../lib/agents";
import { site } from "../../../components/links";

// The docs home as Markdown: `/docs` with `Accept: text/markdown` and `/docs.md` rewrite here.
export const dynamic = "force-static";

export function GET() {
  return markdownResponse(docsIndexMarkdown(), { canonical: `${site.origin}/docs` });
}
