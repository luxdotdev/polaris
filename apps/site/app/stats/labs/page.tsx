import { publicStats } from "../../../lib/stats";
import { StatsUnavailable } from "../_components/unavailable";
import { StatsHeader } from "../_components/header";
import { LabsView } from "../_components/labs-view";
import { labsViewData } from "../_components/view-data";
import { VIEW_COPY, viewMetadata } from "../meta";

export const revalidate = 86_400;

export const generateMetadata = async () => viewMetadata("labs", (await publicStats()).available);

export default async function LabsPage() {
  const stats = await publicStats();

  if (!stats.available) return <StatsUnavailable />;
  const { snapshot } = stats;
  const copy = VIEW_COPY.labs;

  return (
    <>
      <StatsHeader
        through={snapshot.through}
        sample={snapshot.sample}
        title={copy.title}
        lede={copy.lede}
      />
      <LabsView data={labsViewData(snapshot)} />
    </>
  );
}
