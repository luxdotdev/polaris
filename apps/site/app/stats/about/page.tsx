import { publicStats } from "../../../lib/stats";
import { AboutView } from "../_components/about-view";
import { StatsUnavailable } from "../_components/unavailable";
import { StatsHeader } from "../_components/header";
import { VIEW_COPY, viewMetadata } from "../meta";

export const revalidate = 86_400;

export const generateMetadata = async () => viewMetadata("about", (await publicStats()).available);

export default async function AboutPage() {
  const stats = await publicStats();

  if (!stats.available) return <StatsUnavailable />;
  const { snapshot } = stats;
  const copy = VIEW_COPY.about;

  return (
    <>
      <StatsHeader
        through={snapshot.through}
        sample={snapshot.sample}
        title={copy.title}
        lede={copy.lede}
      />
      <AboutView pricesFetchedAt={snapshot.pricesFetchedAt} floor={snapshot.floor} />
    </>
  );
}
