import { docPages } from "../../../../components/docs/pages";
import { docMarkdown, docUrl, markdownResponse, notFoundMarkdown } from "../../../../lib/agents";

// A docs page as Markdown: `/docs/<slug>.md` and `/docs/<slug>` with `Accept: text/markdown` rewrite here.
export function generateStaticParams() {
  return docPages.map((page) => ({ slug: page.slug }));
}

export async function GET(
  _request: Request,
  { params }: { readonly params: Promise<{ readonly slug: string }> }
) {
  const { slug } = await params;
  const body = await docMarkdown(slug);

  if (body === undefined) return markdownResponse(notFoundMarkdown(), { status: 404 });

  return markdownResponse(body, { canonical: docUrl(slug) });
}
