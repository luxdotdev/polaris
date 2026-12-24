/** The status bar (Paper V1): the Host, every branch and how many agent sessions, and who dismisses. */
import { plural } from "../../../shell/copy.ts";
import { useApp } from "../../../shell/hooks.ts";
import { useBooksSupported } from "../data/hooks.tsx";
import type { VulnerabilitiesAt } from "../model/feed.ts";

export const VulnerabilitiesStatusBar = ({ at }: { readonly at: VulnerabilitiesAt }) => {
  // A Daemon with books lets a lead dismiss its own loop's records, on the harnesses it can check
  // the call on (ADR 0146, `leadDismissCall.ts`).
  const books = useBooksSupported(at.hostKey);
  const label = useApp((s) => s.hosts.find((h) => h.key === at.hostKey)?.label);

  const sessions = useApp(
    (s) =>
      [...(s.hostModels[at.hostKey]?.sessions.values() ?? [])].filter(
        (e) => e.session.workspaceId === at.workspaceId
      ).length
  );

  return (
    <div
      className="border-hairline text-caption text-text-subtle flex h-7 shrink-0 items-center gap-3 border-t px-4"
      data-testid="vulnerabilities-status"
    >
      <span className="flex shrink-0 items-center gap-2">
        <span className="bg-text-subtle size-1.5 rounded-full" />
        {label}
      </span>
      <span className="min-w-0 truncate">
        {books ? "" : "All branches · "}
        {plural(sessions, "agent session")}
      </span>
      <span className="ml-auto shrink-0">
        {books
          ? "You, or a lead on Claude Code, Codex or OpenCode, can dismiss · agents can propose"
          : "Only you can dismiss · agents can propose"}
      </span>
    </div>
  );
};
