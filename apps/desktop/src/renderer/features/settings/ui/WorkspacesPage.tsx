/**
 * Settings → Workspaces (ENG-1130): language tooling Trust for every Workspace, seen and changed
 * here as well as from the editor's banner. Trust never gates constellations or worktrees.
 */
import {
  SettingsCard,
  SettingsEmpty,
  SettingsPage,
  SettingsToggleRow,
  SettingsWell,
} from "@polaris/ui";
import { useEffect, useMemo, useState } from "react";
import type { LanguageApi } from "../../../../shared/api.ts";
import { useApp } from "../../../shell/hooks.ts";
import { polaris } from "../../bridge.ts";
import { trustFailure } from "../../editor/trust/model.ts";
import { trustStore, useWorkspaceTrust, workspaceTrustKey } from "../../editor/trust/store.ts";
import { loadWorkspaceTrust, setWorkspaceTrust } from "../../editor/trust/workspace.ts";
import {
  type TrustRead,
  trustCaption,
  trustedCount,
  type WorkspaceTrustRow,
  workspaceTrustRows,
} from "../model/workspaceTrust.ts";
import { sectionInfo } from "../model/sections.ts";
import { useStore } from "zustand";

const HostsGlyph = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
    <rect x="1.5" y="2" width="9" height="3.5" rx="1" fill="none" stroke="currentColor" />
    <rect x="1.5" y="6.5" width="9" height="3.5" rx="1" fill="none" stroke="currentColor" />
  </svg>
);

const Row = ({
  row,
  api,
}: {
  readonly row: WorkspaceTrustRow;
  readonly api: LanguageApi | undefined;
}) => {
  const trust = useWorkspaceTrust(row.hostKey, row.workspaceId);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!row.connected || api === undefined) return;
    void loadWorkspaceTrust(api, row.hostKey, row.workspaceId).then((failure) =>
      setError(failure === null ? null : trustFailure(failure, row.hostLabel))
    );
  }, [api, row.connected, row.hostKey, row.hostLabel, row.workspaceId]);

  const read: TrustRead =
    trust !== null
      ? { kind: "known", trust }
      : error !== null
        ? { kind: "failed", message: error }
        : { kind: "loading" };

  const change = (trusted: boolean) => {
    if (trust === null || api === undefined || busy) return;
    setBusy(true);
    void setWorkspaceTrust(api, row.hostKey, trust, trusted).then((failure) => {
      setBusy(false);
      setError(failure === null ? null : trustFailure(failure, row.hostLabel));
    });
  };

  const caption =
    error !== null && trust !== null ? `${row.hostLabel} · ${error}` : trustCaption(row, read);

  return (
    <div data-testid="workspace-trust" title={row.path}>
      <SettingsToggleRow
        title={row.name}
        caption={caption}
        checked={trust?.trusted === true}
        disabled={!row.connected || trust === null || busy || api === undefined}
        onCheckedChange={change}
      />
    </div>
  );
};

export const WorkspaceTrustCard = ({
  api = polaris().languages,
}: {
  readonly api?: LanguageApi | undefined;
}) => {
  const hosts = useApp((s) => s.hosts);
  const models = useApp((s) => s.hostModels);
  const rows = useMemo(() => workspaceTrustRows(hosts, models), [hosts, models]);

  const trusted = useStore(
    trustStore,
    (state) =>
      rows.filter((row) => {
        const key = state.workspaces[workspaceTrustKey(row.hostKey, row.workspaceId)];

        return key !== undefined && state.trusts[key]?.trusted === true;
      }).length
  );

  return (
    <SettingsCard
      title="Language tooling trust"
      aside={trustedCount(trusted, rows.length)}
      status="Trust gates language tooling only · constellations and worktrees never need it"
    >
      <p className="text-caption text-text-subtle px-gap">
        Trusting a workspace lets language tooling run its own code on its host: its TypeScript and
        plugins, formatters and build scripts. Until then, bundled tools check your code.
      </p>
      {rows.length === 0 ? (
        <SettingsEmpty>No workspaces yet</SettingsEmpty>
      ) : (
        <SettingsWell>
          {rows.map((row) => (
            <Row key={row.key} row={row} api={api} />
          ))}
        </SettingsWell>
      )}
    </SettingsCard>
  );
};

export const WorkspacesPage = () => {
  const info = sectionInfo("workspaces");

  return (
    <SettingsPage
      title={info.title}
      blurb={info.blurb}
      scope="Each host"
      scopeIcon={<HostsGlyph />}
    >
      <WorkspaceTrustCard />
    </SettingsPage>
  );
};
