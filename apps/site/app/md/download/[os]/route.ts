import { links, site } from "../../../../components/links";
import { downloadMarkdown, markdownResponse, notFoundMarkdown } from "../../../../lib/agents";

// /download/mac and /download/windows with `Accept: text/markdown` rewrite here, so an agent reads a page, not a binary.
export function generateStaticParams() {
  return [{ os: "mac" }, { os: "windows" }];
}

export async function GET(
  _request: Request,
  { params }: { readonly params: Promise<{ readonly os: string }> }
) {
  const { os } = await params;
  const body = downloadMarkdown(os);

  if (body === undefined) return markdownResponse(notFoundMarkdown(), { status: 404 });
  const path = os === "mac" ? links.download : links.windows.detect;

  return markdownResponse(body, { canonical: `${site.origin}${path}` });
}
