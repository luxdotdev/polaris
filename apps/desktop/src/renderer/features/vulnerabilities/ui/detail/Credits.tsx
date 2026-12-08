/**
 * Who found it (Paper V1): each credited Sweep with its scope, runner and the Severity it gave,
 * and the disagreement in words. The record ranks by the highest (DESIGN.md, Vulnerabilities).
 */
import type { Sweep, Vulnerability } from "@polaris/protocol";
import { SeverityBadge } from "@polaris/ui";
import { disagreement, foundBy, sweepLabel } from "../../model/copy.ts";
import { Kicker, Runner } from "../bits.tsx";

export const Credits = ({
  v,
  sweeps,
  onOpenSweep,
}: {
  readonly v: Vulnerability;
  readonly sweeps: ReadonlyArray<Sweep>;
  readonly onOpenSweep: (sweep: Sweep) => void;
}) => {
  const disagree = disagreement(v);

  return (
    <section
      className="flex flex-col gap-1"
      aria-label="Found by"
      data-testid="vulnerability-credits"
    >
      <Kicker
        trailing={
          <span
            className="text-caption text-text-subtle tabular shrink-0"
            data-testid="vulnerability-found-by"
          >
            {foundBy(v.credits, sweeps)}
          </span>
        }
      >
        Found by
      </Kicker>
      <ul className="flex flex-col">
        {v.credits.map((credit) => {
          const sweep = sweeps.find((s) => s.id === credit.sweepId);

          return (
            <li key={credit.sweepId} className="flex h-8 items-center gap-3">
              <span className="text-micro text-text-subtle w-6 shrink-0 font-mono">
                {sweepLabel(credit.sweepId)}
              </span>
              <button
                type="button"
                disabled={sweep === undefined}
                onClick={() => sweep !== undefined && onOpenSweep(sweep)}
                className="text-body text-text-default hover:text-text-strong min-w-0 flex-1 cursor-default truncate text-left"
              >
                {sweep?.scope ?? "A sweep no longer listed"}
              </button>
              <span className="flex w-[150px] shrink-0">
                {sweep === undefined ? null : (
                  <Runner harness={sweep.harness} model={sweep.model} />
                )}
              </span>
              <span className="flex w-[78px] shrink-0 justify-end">
                <SeverityBadge severity={credit.severity} />
              </span>
            </li>
          );
        })}
      </ul>
      {disagree === null ? null : (
        <p className="text-caption text-text-subtle" data-testid="vulnerability-disagreement">
          {disagree}
        </p>
      )}
    </section>
  );
};
