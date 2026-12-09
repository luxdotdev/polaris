import { publicStats } from "../../lib/stats";
import { StatsUnavailable } from "./_components/unavailable";
import { StatsHeader } from "./_components/header";
import { ModelsView } from "./_components/models-view";
import { modelsViewData } from "./_components/view-data";
import { VIEW_COPY, viewMetadata } from "./meta";

export const revalidate = 86_400;

export const generateMetadata = async () => viewMetadata("models", (await publicStats()).available);

export default async function ModelsPage() {
  const stats = await publicStats();

  if (!stats.available) return <StatsUnavailable />;
  const { snapshot } = stats;
  const copy = VIEW_COPY.models;

  return (
    <>
      <StatsHeader
        through={snapshot.through}
        sample={snapshot.sample}
        title={copy.title}
        lede={copy.lede}
        display
      />
      <ModelsView data={modelsViewData(snapshot)} />
    </>
  );
}
