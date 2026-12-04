/**
 * The ranked list (Paper V1, V4): a Severity badge lane, the title, then the location, evidence
 * and who found it; under Fixed, the Open ones whose fix still waits for another model.
 */
import { standingFixes, type Vulnerability, type VulnerabilityId } from "@polaris/protocol";
import { cn, SeverityBadge } from "@polaris/ui";
import type { ReactNode } from "react";
import { locationLabel, rowStatus, runnerLabel } from "../model/copy.ts";
import { type Facets, hiddenByStatus } from "../model/facets.ts";
import { Age, Kicker } from "./bits.tsx";

const Row = ({
  v,
  selected,
  onOpen,
  detail,
  withLocation = true,
}: {
  readonly v: Vulnerability;
  readonly selected: boolean;
  readonly onOpen: () => void;
  readonly detail: ReactNode;
  /** Waiting rows say why instead. */
  readonly withLocation?: boolean;
}) => {
  const first = withLocation ? v.locations[0] : undefined;

  return (
    <li>
      <button
        type="button"
        aria-current={selected ? "true" : undefined}
        data-testid="vulnerability-row"
        onClick={onOpen}
        className={cn(
          "hover:bg-fill-hover focus-visible:ring-starlight flex w-full cursor-default items-center gap-3 rounded-[10px] border border-transparent px-2.5 py-gap text-left outline-none focus-visible:ring-2",
          selected && "bg-fill-selected border-hairline"
        )}
      >
        <span className="flex w-[78px] shrink-0">
          <SeverityBadge severity={v.severity} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-body text-text-strong truncate">{v.title}</span>
          <span className="text-caption text-text-subtle flex min-w-0 items-center gap-1.5">
            {first === undefined ? null : (
              <span className="text-code-inline min-w-0 shrink truncate font-mono">
                {locationLabel(first)}
              </span>
            )}
            {detail}
          </span>
        </span>
        <Age at={v.updatedAt} />
      </button>
    </li>
  );
};

const Dot = () => <span aria-hidden="true">·</span>;

const ShownDetail = ({ v }: { readonly v: Vulnerability }) => (
  <>
    <Dot />
    <span className="shrink-0">{v.evidence._tag}</span>
    <Dot />
    <span className="shrink-0 truncate">{rowStatus(v)}</span>
    {v.status === "open" && v.proposedDismissal !== null ? (
      <>
        <Dot />
        <span className="text-text-default shrink-0">Dismissal proposed</span>
      </>
    ) : null}
  </>
);

const WaitingDetail = ({ v }: { readonly v: Vulnerability }) => {
  const fix = standingFixes(v).at(-1);

  return (
    <span className="min-w-0 truncate">
      Still open · fixed on {fix === undefined ? "" : runnerLabel(fix.harness, fix.model)}; a sweep
      on another model confirms it
    </span>
  );
};

export interface VulnerabilityListProps {
  readonly shown: ReadonlyArray<Vulnerability>;
  readonly all: ReadonlyArray<Vulnerability>;
  readonly facets: Facets;
  readonly openId: VulnerabilityId | null;
  readonly onOpen: (id: VulnerabilityId) => void;
  readonly onShowAll: () => void;
}

export const VulnerabilityList = ({
  shown,
  all,
  facets,
  openId,
  onOpen,
  onShowAll,
}: VulnerabilityListProps) => {
  const hidden = hiddenByStatus(all, facets);

  const waiting =
    facets.status === "fixed"
      ? all.filter((v) => v.status === "open" && standingFixes(v).length > 0)
      : [];

  return (
    <div
      className="flex min-h-0 flex-col gap-1 overflow-y-auto p-1.5"
      data-testid="vulnerabilities-list"
    >
      {shown.length === 0 ? (
        <p className="text-caption text-text-subtle px-2.5 py-2">
          No vulnerabilities match these filters.
        </p>
      ) : (
        <ul className="flex flex-col gap-0.5" aria-label="Vulnerabilities">
          {shown.map((v) => (
            <Row
              key={v.id}
              v={v}
              selected={v.id === openId}
              onOpen={() => onOpen(v.id)}
              detail={<ShownDetail v={v} />}
            />
          ))}
        </ul>
      )}
      {waiting.length === 0 ? null : (
        <section className="flex flex-col gap-1 pt-3" aria-label="Fix recorded, waiting">
          <div className="px-2.5">
            <Kicker>Fix recorded · waiting for another model</Kicker>
          </div>
          <ul className="flex flex-col gap-0.5">
            {waiting.map((v) => (
              <Row
                key={v.id}
                v={v}
                selected={v.id === openId}
                onOpen={() => onOpen(v.id)}
                detail={<WaitingDetail v={v} />}
                withLocation={false}
              />
            ))}
          </ul>
        </section>
      )}
      {hidden === null ? null : (
        <p className="text-caption text-text-subtle px-2.5 pt-3">
          {hidden}{" "}
          <button
            type="button"
            onClick={onShowAll}
            className="text-text-default hover:text-text-strong cursor-default"
          >
            Show all
          </button>
        </p>
      )}
    </div>
  );
};
