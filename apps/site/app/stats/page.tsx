import { statsSnapshot } from "../../lib/stats";
import { StatsHeader } from "./_components/header";
import { ModelsView } from "./_components/models-view";
import { modelsViewData } from "./_components/view-data";
import { VIEW_COPY, viewMetadata } from "./meta";

export const revalidate = 86_400;

export const metadata = viewMetadata("models");

export default async function ModelsPage() {
  const snapshot = await statsSnapshot();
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
