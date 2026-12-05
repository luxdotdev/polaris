/** The status bar (Paper E1): the Host and branch, and that probes never sign in. */
import { BranchIcon } from "@polaris/ui";
import { useApp } from "../../../shell/hooks.ts";
import type { ExposureAt } from "../model/store.ts";
import { useBranch } from "./Sidebar.tsx";

export const ExposureStatusBar = ({ at }: { readonly at: ExposureAt }) => {
  const label = useApp((s) => s.hosts.find((h) => h.key === at.hostKey)?.label);
  const branch = useBranch(at);

  return (
    <div
      className="border-hairline text-caption text-text-subtle flex h-7 shrink-0 items-center gap-3 border-t px-4"
      data-testid="exposure-status"
    >
      <span className="flex shrink-0 items-center gap-2">
        <span className="bg-text-subtle size-1.5 rounded-full" />
        {label}
      </span>
      {branch === null ? null : (
        <span className="flex min-w-0 items-center gap-1">
          <BranchIcon size={11} className="shrink-0" />
          <span className="min-w-0 truncate font-mono">{branch}</span>
        </span>
      )}
      <span className="ml-auto shrink-0">Probes from {label} · never signed in</span>
    </div>
  );
};
