import { StatsHeader } from "../../../../../stats/_components/header";
import { LabsView } from "../../../../../stats/_components/labs-view";
import { labsViewData } from "../../../../../stats/_components/view-data";
import { VIEW_COPY } from "../../../../../stats/meta";
import { NoSource } from "../../_components/no-source";
import { preview, previewMetadata } from "../../_lib/preview";

export const generateMetadata = previewMetadata("Labs");

export default async function PreviewLabs({
  params,
}: {
  readonly params: Promise<{ readonly origin: string }>;
}) {
  const { snapshot } = await preview(params);

  if (snapshot === null) return <NoSource />;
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
