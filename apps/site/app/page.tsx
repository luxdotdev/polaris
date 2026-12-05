import type { Metadata } from "next";
import { Features } from "../components/features";
import { FinalCta } from "../components/final-cta";
import { Footer } from "../components/footer";
import { HarnessStrip } from "../components/harness-strip";
import { Hero } from "../components/hero";
import { Hosts } from "../components/hosts";
import { Nav } from "../components/nav";
import { JsonLd } from "../components/json-ld";
import { site } from "../components/links";
import { OpenSource } from "../components/open-source";
import { SkyMotion } from "../components/sky-motion";
import { homeJsonLd } from "../lib/agents";
import { pageMetadata } from "../lib/agents/metadata";

export const metadata: Metadata = pageMetadata({
  title: `${site.name}: ${site.tagline}`,
  socialTitle: site.tagline,
  description: site.description,
  path: "/",
  markdownPath: "/index.md",
});

export default function Home() {
  return (
    <div className="hero-sky relative isolate">
      <JsonLd data={homeJsonLd()} />
      <SkyMotion keepOut="[data-sky-keep-out]" />
      <Nav />
      <main>
        <Hero />
        <HarnessStrip />
        <Features />
        <Hosts />
        <OpenSource />
        <FinalCta />
      </main>
      <Footer />
    </div>
  );
}
