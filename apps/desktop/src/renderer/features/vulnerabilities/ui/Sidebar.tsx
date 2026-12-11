/**
 * The sidebar (Paper V1, V3, V5): the Workspace, the `Vulnerabilities n | Sweeps n` switch, the
 * filter well, then that tab's facets. Facets hide until something is recorded.
 */
import type { VulnerabilityCheckout } from "@polaris/protocol";
import type { BookListing } from "../model/books.ts";
import { SegmentedControl, SEVERITIES, SeverityBadge } from "@polaris/ui";
import { useApp } from "../../../shell/hooks.ts";
import { FilterWell } from "../../requests/ui/sidebar/FilterWell.tsx";
import { sweepLabel } from "../model/copy.ts";
import { facetCount, toggleFacet } from "../model/facets.ts";
import type { VulnerabilitiesAt, VulnerabilityBook } from "../model/feed.ts";
import { type SidebarTab, updateView, useVulnerabilitiesView } from "../model/store.ts";
import { CheckoutPicker } from "./Checkout.tsx";
import { FacetGroup, FacetRow } from "./Facets.tsx";
import { SweepFacets } from "./SweepFacets.tsx";
import { SidebarTop, WorkspaceHeader } from "../../../shell/sidebar/WorkspaceHeader.tsx";

/** How many Sweeps the Sweep facet lists before pointing at the Sweeps tab. */
const SWEEPS_LISTED = 4;

const Count = ({ n }: { readonly n: number | null }) =>
  n === null ? undefined : (
    <span className="text-micro text-text-subtle tabular font-normal">{n}</span>
  );

/** The picker's selection and the listing it offers (ADR 0146); null on a Daemon without books. */
export interface PickerProps {
  readonly checkout: VulnerabilityCheckout;
  readonly listing: BookListing | null;
  readonly onPick: (checkout: VulnerabilityCheckout) => void;
}

const Header = ({ at, books }: { readonly at: VulnerabilitiesAt; readonly books: boolean }) => {
  const name = useApp((s) => s.hostModels[at.hostKey]?.workspaces.get(at.workspaceId)?.name);
  const host = useApp((s) => s.hosts.find((h) => h.key === at.hostKey)?.label);

  return (
    <WorkspaceHeader
      name={name ?? ""}
      caption={books ? (host ?? "") : `${host ?? ""} · all branches`}
    />
  );
};

const STATUSES = [
  { value: "open", label: "Open" },
  { value: "fixed", label: "Fixed" },
  { value: "dismissed", label: "Dismissed" },
] as const;

const VulnerabilityFacets = ({
  at,
  book,
}: {
  readonly at: VulnerabilitiesAt;
  readonly book: VulnerabilityBook;
}) => {
  const { facets } = useVulnerabilitiesView(at);
  const all = book.vulnerabilities;
  const credited = book.sweeps.filter((s) => facetCount(all, facets, "sweep", s.id) > 0);
  const listed = credited.slice(0, SWEEPS_LISTED);
  const pick = (next: typeof facets) => updateView(at, { facets: next, open: null });

  return (
    <>
      <FacetGroup title="Status">
        {STATUSES.map((s) => (
          <FacetRow
            key={s.value}
            label={s.label}
            count={facetCount(all, facets, "status", s.value)}
            selected={facets.status === s.value}
            onPick={() => pick(toggleFacet(facets, "status", s.value))}
          />
        ))}
      </FacetGroup>
      <FacetGroup title="Evidence">
        {(["Proved", "Reasoned"] as const).map((e) => (
          <FacetRow
            key={e}
            label={e}
            count={facetCount(all, facets, "evidence", e)}
            selected={facets.evidence === e}
            onPick={() => pick(toggleFacet(facets, "evidence", e))}
          />
        ))}
      </FacetGroup>
      <FacetGroup title="Severity">
        {SEVERITIES.map((severity) => (
          <FacetRow
            key={severity}
            label={<SeverityBadge severity={severity} />}
            count={facetCount(all, facets, "severity", severity)}
            selected={facets.severity === severity}
            onPick={() => pick(toggleFacet(facets, "severity", severity))}
          />
        ))}
      </FacetGroup>
      {credited.length === 0 ? null : (
        <FacetGroup title="Sweep">
          {listed.map((sweep) => (
            <FacetRow
              key={sweep.id}
              lead={
                <span className="text-micro text-text-subtle w-5 shrink-0 font-mono">
                  {sweepLabel(sweep.id)}
                </span>
              }
              label={sweep.scope}
              count={facetCount(all, facets, "sweep", sweep.id)}
              selected={facets.sweep === sweep.id}
              onPick={() => pick(toggleFacet(facets, "sweep", sweep.id))}
            />
          ))}
          {credited.length > listed.length ? (
            <button
              type="button"
              onClick={() => updateView(at, { tab: "sweeps" })}
              className="text-caption text-text-subtle hover:text-text-default cursor-default px-2.5 py-1 text-left"
            >
              {credited.length - listed.length} more · Sweeps tab
            </button>
          ) : null}
        </FacetGroup>
      )}
    </>
  );
};

export const VulnerabilitiesSidebar = ({
  at,
  book,
  recorded,
  onSweepUnchecked,
  picker,
}: {
  readonly at: VulnerabilitiesAt;
  readonly book: VulnerabilityBook | null;
  readonly recorded: boolean;
  /** Null while the Host is away: no sweep can start. */
  readonly onSweepUnchecked: ((parts: ReadonlyArray<string>) => void) | null;
  readonly picker: PickerProps | null;
}) => {
  const view = useVulnerabilitiesView(at);

  return (
    <aside
      aria-label="Vulnerabilities"
      data-testid="vulnerabilities-sidebar"
      className="flex min-h-0 w-[270px] flex-1 flex-col"
    >
      <SidebarTop>
        <Header at={at} books={picker !== null} />
        <div className="flex flex-col gap-2">
          {picker === null ? null : <CheckoutPicker {...picker} />}
          <SegmentedControl<SidebarTab>
            aria-label="Vulnerabilities or sweeps"
            variant="fill"
            value={view.tab}
            onValueChange={(tab) => updateView(at, { tab })}
            options={[
              {
                value: "vulnerabilities",
                label: "Vulnerabilities",
                badge: <Count n={book?.vulnerabilities.length ?? null} />,
              },
              {
                value: "sweeps",
                label: "Sweeps",
                badge: <Count n={book?.sweeps.length ?? null} />,
              },
            ]}
          />
          {recorded ? (
            view.tab === "vulnerabilities" ? (
              <FilterWell
                text={view.facets.text}
                onText={(text) => updateView(at, { facets: { ...view.facets, text } })}
                label="Filter vulnerabilities by title or path"
                placeholder="Filter by title or path"
                testId="vulnerabilities-filter"
              />
            ) : (
              <FilterWell
                text={view.sweepFacets.text}
                onText={(text) => updateView(at, { sweepFacets: { ...view.sweepFacets, text } })}
                label="Filter sweeps by scope"
                placeholder="Filter sweeps"
                testId="sweeps-filter"
              />
            )
          ) : null}
        </div>
      </SidebarTop>
      <div className="px-panel flex min-h-0 flex-1 flex-col overflow-y-auto pb-2">
        {book === null ? null : !recorded ? (
          <p className="text-caption text-text-subtle px-2 py-2">
            Filters for status, evidence, severity and sweep appear once something is recorded.
          </p>
        ) : view.tab === "vulnerabilities" ? (
          <VulnerabilityFacets at={at} book={book} />
        ) : (
          <SweepFacets at={at} book={book} onSweepUnchecked={onSweepUnchecked} />
        )}
      </div>
    </aside>
  );
};
