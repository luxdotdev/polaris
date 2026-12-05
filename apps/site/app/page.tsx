import { Features } from "../components/features";
import { FinalCta } from "../components/final-cta";
import { Footer } from "../components/footer";
import { HarnessStrip } from "../components/harness-strip";
import { Hero } from "../components/hero";
import { Hosts } from "../components/hosts";
import { Nav } from "../components/nav";
import { OpenSource } from "../components/open-source";
import { SkyMotion } from "../components/sky-motion";

export default function Home() {
  return (
    <div className="hero-sky relative isolate">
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
