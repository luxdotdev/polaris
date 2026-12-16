import type { WorkspaceId } from "@polaris/protocol";
import { SectionHeader } from "@polaris/ui";
import { useMemo } from "react";
import { inboxKey } from "../../features/needs-you/index.ts";
import { needsYou } from "../../routes/topBar.ts";
import type { SessionEntry } from "../../store/hostModel.ts";
import { useApp } from "../hooks.ts";
import { CompactSessionRow } from "./SessionRow.tsx";

interface ElsewhereProps {
  readonly hostKey: string;
  /** The Workspace in view (Workspace bar); null lists other machines only (machine bar). */
  readonly workspaceId: WorkspaceId | null;
  /** Dismissed from Needs You on this Mac: they no longer need you here, so they aren't listed. */
  readonly dismissed: ReadonlySet<string>;
}

interface Waiting {
  readonly hostKey: string;
  readonly entry: SessionEntry;
  readonly where: string;
}

/** Sessions that need you outside what the sidebar shows: the Workspace, or the machine. */
export const Elsewhere = ({ hostKey, workspaceId, dismissed }: ElsewhereProps) => {
  const hosts = useApp((s) => s.hosts);
  const models = useApp((s) => s.hostModels);

  const waiting = useMemo(() => {
    const found: Array<Waiting> = [];

    for (const host of hosts) {
      const model = models[host.key];

      if (model === undefined || (workspaceId === null && host.key === hostKey)) continue;

      for (const entry of model.sessions.values()) {
        const here = host.key === hostKey && entry.session.workspaceId === workspaceId;

        // A Polaris Subagent's request puts its parent in Needs You; it is never listed itself.
        const quiet = dismissed.has(inboxKey(host.key, entry.session.id));

        if (!needsYou(entry) || quiet || here || entry.session.subagent !== undefined) continue;
        const workspace = model.workspaces.get(entry.session.workspaceId);

        found.push({
          hostKey: host.key,
          entry,
          where: host.key === hostKey ? (workspace?.name ?? host.label) : host.label,
        });
      }
    }

    return found;
  }, [hosts, models, hostKey, workspaceId, dismissed]);

  if (waiting.length === 0) return null;

  return (
    <div className="flex flex-col px-2 pt-4">
      <SectionHeader>
        {workspaceId === null ? "Needs you on other hosts" : "Needs you elsewhere"}
      </SectionHeader>
      {waiting.map((w) => (
        <CompactSessionRow
          key={`${w.hostKey}/${w.entry.session.id}`}
          hostKey={w.hostKey}
          entry={w.entry}
          now={0}
          meta={w.where}
        />
      ))}
    </div>
  );
};
