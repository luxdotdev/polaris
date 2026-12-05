/**
 * No sweeps yet (Paper V5): what a sweep is, then the start card. Agents in any session can
 * record a Vulnerability without one.
 */
import { useApp } from "../../../shell/hooks.ts";
import type { VulnerabilitiesAt } from "../model/feed.ts";
import { StartSweepForm } from "./StartSweep.tsx";

export const NoSweepsYet = ({ at }: { readonly at: VulnerabilitiesAt }) => {
  const name = useApp((s) => s.hostModels[at.hostKey]?.workspaces.get(at.workspaceId)?.name);

  return (
    <div className="grid flex-1 place-items-center p-6" data-testid="vulnerabilities-empty">
      <section className="flex w-full max-w-[520px] flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <h2 className="text-heading text-text-strong font-medium">
            No sweeps of {name ?? "this workspace"} yet
          </h2>
          <p className="text-body text-text-subtle">
            A sweep is one agent’s security pass over part of this workspace. It records each
            vulnerability with its evidence, and says what it checked and what it didn’t.
          </p>
        </div>
        <div className="rounded-card border-hairline bg-surface-raised border p-4">
          <StartSweepForm
            at={at}
            sweeps={[]}
            initialScope=""
            testId="vulnerabilities-empty-start"
          />
        </div>
        <p className="text-caption text-text-subtle">
          The sweep starts an agent session in this workspace. Agents in any session can record a
          vulnerability here too.
        </p>
      </section>
    </div>
  );
};
