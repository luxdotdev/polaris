import { statsSnapshot } from "../../../lib/stats";
import { StatsHeader } from "../_components/header";
import { LabsView } from "../_components/labs-view";
import { labsViewData } from "../_components/view-data";
import { VIEW_COPY, viewMetadata } from "../meta";

export const revalidate = 86_400;

export const metadata = viewMetadata("labs");

export default async function LabsPage() {
  const snapshot = await statsSnapshot();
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
