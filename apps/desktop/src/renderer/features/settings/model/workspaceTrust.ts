/**
 * Settings → Workspaces (ENG-1130): each Workspace on every Host with its language tooling Trust.
 * Trust gates language tooling only; constellations and worktrees never need it.
 */
import type * as P from "@polaris/protocol";
import type { HostView } from "../../../../shared/api.ts";
import type { HostModel } from "../../../store/hostModel.ts";

export interface WorkspaceTrustRow {
  /** `hostKey/workspaceId`. */
  readonly key: string;
  readonly hostKey: string;
  readonly hostLabel: string;
  readonly workspaceId: string;
  readonly name: string;
  readonly path: string;
  readonly connected: boolean;
}

/** Shown Workspaces, by name then host, like the other per-Workspace lists in Settings. */
export const workspaceTrustRows = (
  hosts: ReadonlyArray<Pick<HostView, "key" | "label" | "status">>,
  models: Readonly<Record<string, Pick<HostModel, "workspaces">>>
): ReadonlyArray<WorkspaceTrustRow> =>
  hosts
    .flatMap((host) =>
      [...(models[host.key]?.workspaces.values() ?? [])].flatMap((w) =>
        w.hidden
          ? []
          : [
              {
                key: `${host.key}/${w.id}`,
                hostKey: host.key,
                hostLabel: host.label,
                workspaceId: w.id,
                name: w.name,
                path: w.path,
                connected: host.status.state === "connected",
              },
            ]
      )
    )
    .toSorted((a, b) => a.name.localeCompare(b.name) || a.hostLabel.localeCompare(b.hostLabel));

export type TrustRead =
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "known"; readonly trust: typeof P.LanguageTrust.Type };

const DECISION_WORDS = {
  trusted: "Trusted",
  declined: "Not trusted",
  undecided: "Not decided yet · the editor asks",
} as const;

/** The row's caption: "Vega Studio · Trusted", or why its Trust can't be read. */
export const trustCaption = (row: WorkspaceTrustRow, read: TrustRead) => {
  if (!row.connected) return `${row.hostLabel} · isn't connected`;

  if (read.kind === "loading") return `${row.hostLabel} · checking…`;

  if (read.kind === "failed") return `${row.hostLabel} · ${read.message}`;

  const decision = read.trust.decision ?? (read.trust.trusted ? "trusted" : "declined");

  return `${row.hostLabel} · ${DECISION_WORDS[decision]}`;
};

/** The card's aside: "2 of 5 trusted". */
export const trustedCount = (trusted: number, total: number) =>
  total === 0 ? "No workspaces" : `${trusted} of ${total} trusted`;
