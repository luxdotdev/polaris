import type { Metadata } from "next";
import { site } from "../../components/links";
import { socialImage } from "../../lib/agents/metadata";

/** Each view's title and lede, shared by its header and its metadata. */
export const VIEW_COPY = {
  models: {
    path: "/stats",
    title: "What agents run on Polaris.",
    metaTitle: "Stats",
    lede: "Anonymous totals from hosts that send usage metrics. A Model is named only on days when at least 25 eligible hosts run it. The rest goes into Other.",
  },
  labs: {
    path: "/stats/labs",
    title: "Labs",
    metaTitle: "Labs · Stats",
    lede: "The companies that make the Models agents run on Polaris, by share of output tokens, Turns and estimated spend.",
  },
  harnesses: {
    path: "/stats/harnesses",
    title: "Harnesses",
    metaTitle: "Harnesses · Stats",
    lede: "The coding agents people run through Polaris, ranked by output tokens, with each one's most-used Model and Reach.",
  },
  about: {
    path: "/stats/about",
    title: "About this data",
    metaTitle: "About this data · Stats",
    lede: "Who's counted, how each figure is measured, and what these statistics can't show.",
  },
} as const;

/** A view's metadata; kept out of search while the public gate is closed. */
export const viewMetadata = (view: keyof typeof VIEW_COPY, available: boolean): Metadata => {
  const copy = VIEW_COPY[view];

  return {
    robots: available ? undefined : { index: false, follow: true },
    title: `${copy.metaTitle} · ${site.name}`,
    description: copy.lede,
    alternates: { canonical: copy.path },
    openGraph: {
      title: copy.metaTitle,
      description: copy.lede,
      url: copy.path,
      images: [socialImage],
    },
  };
};
