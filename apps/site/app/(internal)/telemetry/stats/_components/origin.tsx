"use client";

import { usePathname } from "next/navigation";
import { ORIGINS, type StatsOrigin } from "../../../../../lib/stats/types";
import { Segments } from "../../_components/ui";

const LABELS = { live: "Live", seed: "Seed", both: "Both" } as const;

/** Live, Seed or Both; switching keeps the view in sight. */
export function OriginControl({
  base,
  origin,
}: {
  readonly base: string;
  readonly origin: StatsOrigin;
}) {
  const view = (usePathname() ?? "").slice(`${base}/${origin}`.length);

  return (
    <Segments
      label="Origin"
      options={ORIGINS.map((choice) => ({
        label: LABELS[choice],
        href: `${base}/${choice}${view}`,
        active: choice === origin,
      }))}
    />
  );
}
