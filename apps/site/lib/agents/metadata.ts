/** Page metadata every route shares: canonical URL, Markdown alternate, OpenGraph and Twitter cards. */
import type { Metadata } from "next";
import shot from "../../../../design/assets/site/shot-orchestrate.png";
import { site } from "../../components/links";

export const socialImage = {
  url: shot.src,
  width: shot.width,
  height: shot.height,
  alt: "The Polaris Orchestrator",
};

export type PageMetadata = {
  readonly title: string;
  readonly description: string;
  /** The page's path, such as `/docs/install`; the canonical URL. */
  readonly path: string;
  /** The path of the page's Markdown version, linked as `rel="alternate" type="text/markdown"`. */
  readonly markdownPath: string;
  /** The title in link previews, when it should differ from the document title. */
  readonly socialTitle?: string;
  readonly type?: "website" | "article";
};

export function pageMetadata(page: PageMetadata): Metadata {
  const socialTitle = page.socialTitle ?? page.title;

  return {
    title: page.title,
    description: page.description,
    alternates: { canonical: page.path, types: { "text/markdown": page.markdownPath } },
    openGraph: {
      type: page.type ?? "website",
      siteName: site.name,
      locale: "en_US",
      url: page.path,
      title: socialTitle,
      description: page.description,
      images: [socialImage],
    },
    twitter: {
      card: "summary_large_image",
      title: socialTitle,
      description: page.description,
      images: [socialImage],
    },
  };
}
