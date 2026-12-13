/**
 * The Sweeps tab's facets (Paper V3): running or done, the runner, and what no Sweep has
 * checked yet, with "Sweep what's unchecked".
 */
import type { Sweep } from "@polaris/protocol";
import { runnerLabel } from "../model/copy.ts";
import { uncheckedParts } from "../model/coverage.ts";
import type { VulnerabilitiesAt, VulnerabilityBook } from "../model/feed.ts";
import { type SweepFacets as Picked, updateView, useVulnerabilitiesView } from "../model/store.ts";
import { Hue } from "./bits.tsx";
import { FacetGroup, FacetRow } from "./Facets.tsx";

/** How many unchecked parts the sidebar lists. */
const UNCHECKED_LISTED = 6;

const stateOf = (sweep: Sweep) => (sweep.endedAt === null ? "running" : "done");

export const sweepMatches = (sweep: Sweep, picked: Picked) =>
  (picked.state === null || stateOf(sweep) === picked.state) &&
  (picked.runner === null || runnerLabel(sweep.harness, sweep.model) === picked.runner) &&
  sweep.scope.toLowerCase().includes(picked.text.trim().toLowerCase());

export const SweepFacets = ({
  at,
  book,
  onSweepUnchecked,
}: {
  readonly at: VulnerabilitiesAt;
  readonly book: VulnerabilityBook;
  readonly onSweepUnchecked: ((parts: ReadonlyArray<string>) => void) | null;
}) => {
  const picked = useVulnerabilitiesView(at).sweepFacets;

  const pick = (change: Partial<Picked>) =>
    updateView(at, { sweepFacets: { ...picked, ...change }, openSweep: null });

  const runners = [
    ...new Map(book.sweeps.map((s) => [runnerLabel(s.harness, s.model), s.harness])).entries(),
  ];

  const unchecked = uncheckedParts(book.sweeps);

  const count = (change: Partial<Picked>) =>
    book.sweeps.filter((s) => sweepMatches(s, { ...picked, ...change })).length;

  return (
    <>
      <FacetGroup title="State">
        {(["running", "done"] as const).map((state) => (
          <FacetRow
            key={state}
            label={state === "running" ? "Running" : "Done"}
            count={count({ state })}
            selected={picked.state === state}
            onPick={() => pick({ state: picked.state === state ? null : state })}
          />
        ))}
      </FacetGroup>
      <FacetGroup title="Model">
        {runners.map(([runner, harness]) => (
          <FacetRow
            key={runner}
            lead={<Hue harness={harness} />}
            label={runner}
            count={count({ runner })}
            selected={picked.runner === runner}
            onPick={() => pick({ runner: picked.runner === runner ? null : runner })}
          />
        ))}
      </FacetGroup>
      {unchecked.length === 0 ? null : (
        <FacetGroup
          title="No sweep has checked"
          trailing={<span className="text-micro text-text-subtle tabular">{unchecked.length}</span>}
        >
          <ul className="flex flex-col" data-testid="vulnerabilities-unchecked">
            {unchecked.slice(0, UNCHECKED_LISTED).map((part) => (
              <li
                key={part}
                className="text-code-inline text-text-default truncate px-2.5 py-1 font-mono"
                title={part}
              >
                {part}
              </li>
            ))}
          </ul>
          <button
            type="button"
            data-testid="vulnerabilities-sweep-unchecked"
            disabled={onSweepUnchecked === null}
            onClick={() => onSweepUnchecked?.(unchecked)}
            className="text-caption text-text-default hover:bg-fill-hover focus-visible:ring-starlight cursor-default rounded-full px-2.5 py-1.5 text-left outline-none focus-visible:ring-2 disabled:opacity-(--opacity-dimmed) disabled:hover:bg-transparent"
          >
            Sweep what’s unchecked
          </button>
        </FacetGroup>
      )}
    </>
  );
};
