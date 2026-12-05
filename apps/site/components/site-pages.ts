/** The pages outside the docs that say who makes Polaris, how to reach them and what data is sent. Each is content/pages/<slug>.mdx. */
export type SitePage = {
  readonly slug: "about" | "contact" | "privacy";
  readonly title: string;
  /** The footer's link text. */
  readonly label: string;
  readonly description: string;
  /** When the page last changed in substance, ISO date. */
  readonly updated: string;
};

export const sitePages: readonly SitePage[] = [
  {
    slug: "about",
    title: "About Polaris",
    label: "About",
    description:
      "Polaris is a free, open source desktop app for supervising coding agents, made by lux.dev LLC.",
    updated: "2026-12-04",
  },
  {
    slug: "contact",
    title: "Contact",
    label: "Contact",
    description:
      "How to report a bug, ask a question, request a feature or report a vulnerability.",
    updated: "2026-12-04",
  },
  {
    slug: "privacy",
    title: "Privacy",
    label: "Privacy",
    description:
      "What the Polaris apps, the daemon and this site send, who receives it, and how to turn it off.",
    updated: "2026-12-04",
  },
];

export const findSitePage = (slug: string): SitePage | undefined =>
  sitePages.find((page) => page.slug === slug);
