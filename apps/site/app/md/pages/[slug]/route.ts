import { sitePages } from "../../../../components/site-pages";
import {
  markdownResponse,
  notFoundMarkdown,
  sitePageMarkdown,
  sitePageUrl,
} from "../../../../lib/agents";

// /about, /contact and /privacy as Markdown: their `.md` URLs and `Accept: text/markdown` rewrite here.
export function generateStaticParams() {
  return sitePages.map((page) => ({ slug: page.slug }));
}

export async function GET(
  _request: Request,
  { params }: { readonly params: Promise<{ readonly slug: string }> }
) {
  const { slug } = await params;
  const body = await sitePageMarkdown(slug);

  if (body === undefined) return markdownResponse(notFoundMarkdown(), { status: 404 });

  return markdownResponse(body, { canonical: sitePageUrl(slug) });
}
