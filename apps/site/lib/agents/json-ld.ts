/** schema.org JSON-LD for the home page (SoftwareApplication) and docs pages (TechArticle, BreadcrumbList). */
import { findDoc } from "../../components/docs/pages";
import { links, repo, site } from "../../components/links";
import { docUrl, sdkPackage } from "./content";

/** A JSON-LD value; `undefined` properties are left out when serialised. */
export type JsonLdValue =
  | string
  | number
  | boolean
  | undefined
  | readonly JsonLdValue[]
  | { readonly [key: string]: JsonLdValue };

export type JsonLd = { readonly [key: string]: JsonLdValue };

const organizationId = `${site.origin}/#organization`;

const websiteId = `${site.origin}/#website`;

const appId = `${site.origin}/#software`;

/** lux.dev LLC, the publisher of the site and the app. */
export const organization = {
  "@type": "Organization",
  "@id": organizationId,
  name: "lux.dev LLC",
  alternateName: "lux.dev",
  url: "https://lux.dev",
  sameAs: ["https://github.com/luxdotdev"],
  address: {
    "@type": "PostalAddress",
    streetAddress: "815 N Aurora St, Unit A",
    addressLocality: "Ithaca",
    addressRegion: "NY",
    postalCode: "14850",
    addressCountry: "US",
  },
  knowsAbout: ["coding agent orchestration", "Claude Code", "Codex", "developer tools"],
  contactPoint: [
    {
      "@type": "ContactPoint",
      contactType: "customer support",
      url: `${site.origin}/contact`,
      availableLanguage: "en",
    },
    {
      "@type": "ContactPoint",
      contactType: "security",
      email: "security@lux.dev",
      url: `${repo}/security`,
    },
  ],
} satisfies JsonLd;

const website = {
  "@type": "WebSite",
  "@id": websiteId,
  name: site.name,
  url: `${site.origin}/`,
  description: site.description,
  inLanguage: "en",
  publisher: { "@id": organizationId },
} satisfies JsonLd;

const softwareApplication = {
  "@type": "SoftwareApplication",
  "@id": appId,
  name: site.name,
  description: site.description,
  url: `${site.origin}/`,
  applicationCategory: "DeveloperApplication",
  applicationSubCategory: "Coding agent orchestrator",
  operatingSystem: "macOS (Apple silicon); Windows (experimental)",
  downloadUrl: `${site.origin}${links.download}`,
  softwareHelp: { "@type": "WebPage", url: `${site.origin}${links.docs}` },
  releaseNotes: links.changelog,
  license: "https://www.apache.org/licenses/LICENSE-2.0",
  isAccessibleForFree: true,
  offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
  keywords:
    "coding agent orchestrator, Claude Code, Codex, agent sessions, code review, SSH remote hosts, open source",
  author: { "@id": organizationId },
  publisher: { "@id": organizationId },
  sameAs: [repo, `https://www.npmjs.com/package/${sdkPackage}`],
} satisfies JsonLd;

/** The home page's graph: the organization, the website and the app. */
export function homeJsonLd() {
  return {
    "@context": "https://schema.org",
    "@graph": [organization, website, softwareApplication],
  } satisfies JsonLd;
}

/** A docs page's article and breadcrumbs; undefined for an unknown slug. */
export function docJsonLd(slug: string): JsonLd | undefined {
  const doc = findDoc(slug);

  if (!doc) return undefined;
  const url = docUrl(slug);

  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "TechArticle",
        "@id": `${url}#article`,
        headline: doc.page.title,
        description: doc.page.description,
        url,
        inLanguage: "en",
        articleSection: doc.group,
        keywords: doc.page.keywords?.join(", "),
        about: { "@id": appId },
        isPartOf: { "@id": websiteId },
        publisher: { "@id": organizationId },
        encoding: {
          "@type": "MediaObject",
          encodingFormat: "text/markdown",
          contentUrl: `${url}.md`,
        },
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Docs", item: `${site.origin}/docs` },
          { "@type": "ListItem", position: 2, name: doc.page.title, item: url },
        ],
      },
    ],
  };
}

/** Serialises JSON-LD for a `<script>`, escaping `<` so no string can close the tag. */
export function jsonLdScript(data: JsonLd): string {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}
