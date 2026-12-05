/**
 * A link into the view (`routes/vulnerabilities.ts`, sent from conversation rows): decoded at the
 * boundary, then checked against the Hosts and Workspaces this app has, so a stale link says so
 * rather than opening some other Workspace.
 */
import { VulnerabilityId, WorkspaceId } from "@polaris/protocol";
import { Option, Schema } from "effect";
import type { HostView } from "../../../../shared/api.ts";
import type { VulnerabilitiesIntent } from "../../../routes/vulnerabilities.ts";
import type { HostModel } from "../../../store/hostModel.ts";
import type { VulnerabilitiesAt } from "./feed.ts";

export const LinkIntent = Schema.Struct({
  view: Schema.Literal("vulnerabilities"),
  hostKey: Schema.String.check(Schema.isMinLength(1)),
  workspaceId: WorkspaceId,
  /** Null opens the Workspace's list. */
  vulnerabilityId: Schema.NullOr(VulnerabilityId),
});

export type LinkIntent = typeof LinkIntent.Type;

/** The route's intent checked by its Schema, or null when malformed (dropped, never acted on). */
export const decodeIntent = (intent: VulnerabilitiesIntent): LinkIntent | null =>
  Option.getOrNull(Schema.decodeUnknownOption(LinkIntent)(intent));

/** Why a link can't open its Workspace. */
export interface LinkProblem {
  readonly title: string;
  readonly fact: string;
}

/** Null when the exact Host is connected and has the Workspace. */
export const linkProblem = (
  at: VulnerabilitiesAt,
  hosts: ReadonlyArray<HostView>,
  models: Readonly<Record<string, HostModel | undefined>>
): LinkProblem | null => {
  const host = hosts.find((h) => h.key === at.hostKey);

  if (host === undefined)
    return {
      title: "That workspace isn’t connected",
      fact: "The link names a host this app doesn’t have. Nothing else was opened.",
    };

  if (host.status.state !== "connected")
    return {
      title: "That workspace isn’t connected",
      fact: `${host.label} isn’t connected. Open the link again once it is.`,
    };

  if (models[at.hostKey]?.workspaces.has(at.workspaceId) !== true)
    return {
      title: `That workspace isn’t on ${host.label}`,
      fact: "It may have been removed from the host. Nothing else was opened.",
    };

  return null;
};
