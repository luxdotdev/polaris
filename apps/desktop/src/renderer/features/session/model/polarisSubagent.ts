/**
 * Polaris Subagents (ADR 0143): Agent Sessions of their own, shown with the same cards, rows and
 * Output tab as a Harness's Subagents. These read the roster entry's `source` for what differs.
 */
import {
  type ApprovalRequest,
  type HarnessKind,
  type Subagent,
  SubagentSource,
} from "@polaris/protocol";

/** A Polaris Subagent's own session, Harness and name; null for a Harness's Subagent. */
export const polarisSource = (subagent: Pick<Subagent, "source">) => {
  const source = subagent.source;

  return source !== undefined && SubagentSource.guards.Polaris(source) ? source : null;
};

/** The moon's hue: a Polaris Subagent's own Harness; a Harness's Subagent keeps its parent's. */
export const subagentHarness = <H extends HarnessKind | null>(
  subagent: Pick<Subagent, "source">,
  parent: H
): HarnessKind | H => polarisSource(subagent)?.harness ?? parent;

/** What the user calls it: a Polaris Subagent by its name (`neon`), else its agent type. */
export const subagentName = (subagent: Pick<Subagent, "source" | "agent">): string =>
  polarisSource(subagent)?.name ?? subagent.agent ?? "Subagent";

/** Who asks in an Approval shown in the parent: the Polaris Subagent's name, else null. */
export const approvalAsker = (request: Pick<ApprovalRequest, "subagent">): string | null =>
  request.subagent?.name ?? null;

/** The session that owns an Approval: the Polaris Subagent's own, else the one showing it. */
export const approvalSession = <S extends string>(
  request: Pick<ApprovalRequest, "subagent">,
  shownIn: S
): S | ApprovalRequest["sessionId"] => request.subagent?.sessionId ?? shownIn;
