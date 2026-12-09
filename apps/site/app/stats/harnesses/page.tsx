import { publicStats } from "../../../lib/stats";
import { StatsUnavailable } from "../_components/unavailable";
import { StatsHeader } from "../_components/header";
import { HarnessesView } from "../_components/harnesses-view";
import { harnessesViewData } from "../_components/view-data";
import { VIEW_COPY, viewMetadata } from "../meta";

export const revalidate = 86_400;

export const generateMetadata = async () =>
  viewMetadata("harnesses", (await publicStats()).available);

export default async function HarnessesPage() {
  const stats = await publicStats();

  if (!stats.available) return <StatsUnavailable />;
  const { snapshot } = stats;
  const copy = VIEW_COPY.harnesses;

  return (
    <>
      <StatsHeader
        through={snapshot.through}
        sample={snapshot.sample}
        title={copy.title}
        lede={copy.lede}
      />
      <HarnessesView data={harnessesViewData(snapshot)} />
    </>
  );
}
