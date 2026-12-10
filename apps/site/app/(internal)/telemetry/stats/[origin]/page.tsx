import { StatsHeader } from "../../../../stats/_components/header";
import { ModelsView } from "../../../../stats/_components/models-view";
import { modelsViewData } from "../../../../stats/_components/view-data";
import { VIEW_COPY } from "../../../../stats/meta";
import { NoSource } from "../_components/no-source";
import { preview, previewMetadata } from "../_lib/preview";

export const generateMetadata = previewMetadata("Models");

export default async function PreviewModels({
  params,
}: {
  readonly params: Promise<{ readonly origin: string }>;
}) {
  const { snapshot } = await preview(params);

  if (snapshot === null) return <NoSource />;
  const copy = VIEW_COPY.models;

  return (
    <>
      <StatsHeader
        through={snapshot.through}
        sample={snapshot.sample}
        title={copy.title}
        lede={copy.lede}
      />
      <ModelsView data={modelsViewData(snapshot)} />
    </>
  );
}
