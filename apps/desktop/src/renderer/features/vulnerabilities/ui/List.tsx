/**
 * The ranked list (Paper V1, V4): a Severity badge lane, the title, then the location, evidence
 * and who found it; under Fixed, the Open ones whose fix still waits for another model.
 */
import { standingFixes, type Vulnerability, type VulnerabilityId } from "@polaris/protocol";
import { cn, SeverityBadge } from "@polaris/ui";
import { Match } from "effect";
import { type ReactNode, useMemo } from "react";
import type { CheckoutName } from "../model/books.ts";
import { locationLabel, rowStatus, runnerLabel } from "../model/copy.ts";
import { type Facets, hiddenByStatus } from "../model/facets.ts";
import { Age, Kicker } from "./bits.tsx";
import { StateMarker } from "./Checkout.tsx";
import { PreExistingLabel } from "./PreExistingLabel.tsx";
import { VirtualRows } from "./VirtualRows.tsx";

const Row = ({
  v,
  selected,
  onOpen,
  detail,
  withLocation = true,
  checkout,
}: {
  readonly v: Vulnerability;
  /** Its book's state word ("removed") goes beside the title, as the pre-existing label does. */
  readonly checkout: CheckoutName | null;
  readonly selected: boolean;
  readonly onOpen: () => void;
  readonly detail: ReactNode;
  /** Waiting rows say why instead. */
  readonly withLocation?: boolean;
}) => {
  const first = withLocation ? v.locations[0] : undefined;

  return (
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
        <span className="flex min-w-0 items-center gap-2">
          <span className="text-body text-text-strong truncate">{v.title}</span>
          {v.preExisting === true ? <PreExistingLabel /> : null}
          {checkout?.state == null ? null : <StateMarker state={checkout.state} />}
        </span>
        <span className="text-caption text-text-subtle flex min-w-0 items-center gap-1.5 overflow-hidden">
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
  );
};

const Dot = () => <span aria-hidden="true">·</span>;

/** The record's own book, when the Daemon places records (ADR 0146). */
const Placed = ({ checkout }: { readonly checkout: CheckoutName | null }) =>
  checkout === null ? null : (
    <>
      <Dot />
      <span
        className="min-w-[8ch] shrink truncate"
        data-testid="row-checkout"
        title={checkout.name}
      >
        {checkout.name}
      </span>
    </>
  );

const ShownDetail = ({
  v,
  checkout,
}: {
  readonly v: Vulnerability;
  readonly checkout: CheckoutName | null;
}) => (
  <>
    <Placed checkout={checkout} />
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

const WaitingDetail = ({
  v,
  checkout,
}: {
  readonly v: Vulnerability;
  readonly checkout: CheckoutName | null;
}) => {
  const fix = standingFixes(v).at(-1);

  return (
    <>
      <span className="min-w-0 truncate">
        Still open · fixed on {fix === undefined ? "" : runnerLabel(fix.harness, fix.model)} ·
        awaiting confirmation
      </span>
      <Placed checkout={checkout} />
    </>
  );
};

export interface VulnerabilityListProps {
  readonly shown: ReadonlyArray<Vulnerability>;
  readonly all: ReadonlyArray<Vulnerability>;
  readonly facets: Facets;
  readonly openId: VulnerabilityId | null;
  readonly onOpen: (id: VulnerabilityId) => void;
  readonly onShowAll: () => void;
  /** Each record's checkout; null without books (an older Daemon). */
  readonly checkoutOf?: (v: Vulnerability) => CheckoutName | null;
}

const NO_CHECKOUT = () => null;

type ListRow =
  | { readonly kind: "record"; readonly v: Vulnerability; readonly waiting: boolean }
  | { readonly kind: "none" }
  | { readonly kind: "waiting-heading" }
  | { readonly kind: "hidden"; readonly text: string };

/** The rows in order: the shown records, then under Fixed the waiting ones, then what's hidden. */
export const listRows = (
  shown: ReadonlyArray<Vulnerability>,
  all: ReadonlyArray<Vulnerability>,
  facets: Facets
): ReadonlyArray<ListRow> => {
  const hidden = hiddenByStatus(all, facets);

  const waiting =
    facets.status === "fixed"
      ? all.filter((v) => v.status === "open" && standingFixes(v).length > 0)
      : [];

  return [
    ...(shown.length === 0
      ? [{ kind: "none" } as const]
      : shown.map((v) => ({ kind: "record", v, waiting: false }) as const)),
    ...(waiting.length === 0
      ? []
      : [
          { kind: "waiting-heading" } as const,
          ...waiting.map((v) => ({ kind: "record", v, waiting: true }) as const),
        ]),
    ...(hidden === null ? [] : [{ kind: "hidden", text: hidden } as const]),
  ];
};

const rowKey = (row: ListRow) =>
  Match.value(row).pipe(
    Match.discriminatorsExhaustive("kind")({
      record: (r) => `${r.waiting ? "waiting" : "shown"}:${r.v.id}`,
      none: () => "none",
      "waiting-heading": () => "waiting-heading",
      hidden: () => "hidden",
    })
  );

const rowId = (row: ListRow) => (row.kind === "record" ? row.v.id : null);

const ROW_ESTIMATE = 56;

const estimate = (row: ListRow) => (row.kind === "record" ? ROW_ESTIMATE : 36);

export const VulnerabilityList = ({
  shown,
  all,
  facets,
  openId,
  onOpen,
  onShowAll,
  checkoutOf = NO_CHECKOUT,
}: VulnerabilityListProps) => {
  const rows = useMemo(() => listRows(shown, all, facets), [shown, all, facets]);

  const render = (row: ListRow): ReactNode =>
    Match.value(row).pipe(
      Match.discriminatorsExhaustive("kind")({
        record: ({ v, waiting }) => (
          <Row
            v={v}
            selected={v.id === openId}
            onOpen={() => onOpen(v.id)}
            detail={
              waiting ? (
                <WaitingDetail v={v} checkout={checkoutOf(v)} />
              ) : (
                <ShownDetail v={v} checkout={checkoutOf(v)} />
              )
            }
            withLocation={!waiting}
            checkout={checkoutOf(v)}
          />
        ),
        none: () => (
          <p className="text-caption text-text-subtle px-2.5 py-2">
            No vulnerabilities match these filters.
          </p>
        ),
        "waiting-heading": () => (
          <div className="px-2.5 pt-3 pb-1" aria-label="Awaiting confirmation">
            <Kicker>Awaiting confirmation</Kicker>
          </div>
        ),
        hidden: ({ text }) => (
          <p className="text-caption text-text-subtle px-2.5 pt-3">
            {text}{" "}
            <button
              type="button"
              onClick={onShowAll}
              className="text-text-default hover:text-text-strong cursor-default"
            >
              Show all
            </button>
          </p>
        ),
      })
    );

  return (
    <VirtualRows
      rows={rows}
      keyOf={rowKey}
      idOf={rowId}
      estimate={estimate}
      render={render}
      openId={openId}
      onOpen={onOpen}
      label="Vulnerabilities"
      testId="vulnerabilities-list"
    />
  );
};
