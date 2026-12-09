import { PUBLIC_FLOOR } from "../../../../../lib/stats/floor";
import { dayLabel } from "../../../../../lib/stats/format";
import type { PublicStatus } from "../_lib/preview";

const SOURCE_VARS = "TELEMETRY_AXIOM_QUERY_TOKEN and TELEMETRY_AXIOM_DATASET";

/** What the banner says about the public page; plain text, so the tests read it as the admin does. */
export const publicStatusText = (status: PublicStatus): string => {
  if (!status.configured) {
    return status.sourceFailed
      ? "The public page is hidden: the stats source is temporarily unavailable."
      : `The public page is hidden: no stats source is configured. Set ${SOURCE_VARS}.`;
  }

  const counted = `${status.hosts} live ${status.hosts === 1 ? "Host" : "Hosts"} reported on ${dayLabel(status.through, true)}`;
  const sample = status.sample ? " (sample data)" : "";

  return status.open
    ? `The public page is live: ${counted}${sample}, of the ${status.needed} it needs.`
    : `The public page is hidden: ${counted}${sample}, of the ${status.needed} it needs.`;
};

/** Above the views: the public page's state, and that this preview shows what it won't. */
export function PublicStatusBanner({ status }: { readonly status: PublicStatus }) {
  const open = status.configured && status.open;

  return (
    <section
      role="status"
      aria-label="Public page"
      className="border-hairline bg-surface-sunken rounded-control flex flex-col gap-1 border px-3 py-2.5"
    >
      <p className="text-label text-text-strong flex items-center gap-2">
        <span className="border-hairline text-caption text-text-subtle rounded-full border px-2 py-0.5">
          {open ? "Live" : "Hidden"}
        </span>
        {publicStatusText(status)}
      </p>
      <p className="text-caption text-text-subtle">
        This preview names every Model, lab and Harness, however few Hosts used it: the public page
        groups any under {PUBLIC_FLOOR} Hosts as Other. Nothing here is public.
      </p>
    </section>
  );
}
