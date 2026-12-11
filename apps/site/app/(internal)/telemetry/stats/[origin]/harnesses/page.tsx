import { StatsHeader } from "../../../../../stats/_components/header";
import { HarnessesView } from "../../../../../stats/_components/harnesses-view";
import { harnessesViewData } from "../../../../../stats/_components/view-data";
import { VIEW_COPY } from "../../../../../stats/meta";
import { NoSource } from "../../_components/no-source";
import { preview, previewMetadata } from "../../_lib/preview";

export const generateMetadata = previewMetadata("Harnesses");

export default async function PreviewHarnesses({
  params,
}: {
  readonly params: Promise<{ readonly origin: string }>;
}) {
  const { snapshot } = await preview(params);

  if (snapshot === null) return <NoSource />;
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
