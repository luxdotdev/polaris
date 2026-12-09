import { PUBLIC_FLOOR } from "../../../../../../lib/stats";
import { AboutView } from "../../../../../stats/_components/about-view";
import { StatsHeader } from "../../../../../stats/_components/header";
import { VIEW_COPY } from "../../../../../stats/meta";
import { NoSource } from "../../_components/no-source";
import { preview, previewMetadata } from "../../_lib/preview";

export const generateMetadata = previewMetadata("About this data");

/** The copy as the public page will read it, so it names the public floor. */
export default async function PreviewAbout({
  params,
}: {
  readonly params: Promise<{ readonly origin: string }>;
}) {
  const { snapshot } = await preview(params);

  if (snapshot === null) return <NoSource />;
  const copy = VIEW_COPY.about;

  return (
    <>
      <StatsHeader
        through={snapshot.through}
        sample={snapshot.sample}
        title={copy.title}
        lede={copy.lede}
      />
      <AboutView pricesFetchedAt={snapshot.pricesFetchedAt} floor={PUBLIC_FLOOR} />
    </>
  );
}
