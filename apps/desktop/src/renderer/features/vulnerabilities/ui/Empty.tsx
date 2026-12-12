/**
 * No sweeps yet (Paper V5): what a sweep is, then the start card. Agents in any session can
 * record a Vulnerability without one.
 */
import { useEffect } from "react";
import { useApp } from "../../../shell/hooks.ts";
import type { VulnerabilitiesAt } from "../model/feed.ts";
import { forgetSettledSweepStart } from "../model/sweepStart.ts";
import { StartSweepForm } from "./StartSweep.tsx";

export const NoSweepsYet = ({
  at,
  canAct,
}: {
  readonly at: VulnerabilitiesAt;
  readonly canAct: boolean;
}) => {
  const name = useApp((s) => s.hostModels[at.hostKey]?.workspaces.get(at.workspaceId)?.name);

  // Leaving this card, a settled start is done with; one still out keeps its reply.
  const { hostKey, workspaceId } = at;

  useEffect(() => () => forgetSettledSweepStart({ hostKey, workspaceId }), [hostKey, workspaceId]);

  return (
    <div className="grid flex-1 place-items-center p-6" data-testid="vulnerabilities-empty">
      <section className="flex w-full max-w-[520px] flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <h2 className="text-heading text-text-strong font-medium">
            No sweeps of {name ?? "this workspace"} yet
          </h2>
          <p className="text-body text-text-subtle">
            Run a sweep to check part of this workspace for vulnerabilities and record coverage.
          </p>
        </div>
        <div className="rounded-card border-hairline bg-surface-raised border p-4">
          <StartSweepForm
            at={at}
            sweeps={[]}
            initialScope=""
            disabled={!canAct}
            testId="vulnerabilities-empty-start"
          />
        </div>
        <p className="text-caption text-text-subtle">
          Starts an agent session in this workspace. Any session can record vulnerabilities here.
        </p>
      </section>
    </div>
  );
};
