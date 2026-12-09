import { statsSnapshot } from "../../../lib/stats";
import { StatsHeader } from "../_components/header";
import { HarnessesView } from "../_components/harnesses-view";
import { harnessesViewData } from "../_components/view-data";
import { VIEW_COPY, viewMetadata } from "../meta";

export const revalidate = 86_400;

export const metadata = viewMetadata("harnesses");

export default async function HarnessesPage() {
  const snapshot = await statsSnapshot();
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
