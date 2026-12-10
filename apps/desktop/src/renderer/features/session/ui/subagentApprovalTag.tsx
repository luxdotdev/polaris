/**
 * A Polaris Subagent's Approval in its parent's conversation (ADR 0143): every card kind carries
 * the Subagent's moon and name above it, so the user knows who asks before they answer.
 */
import type { ApprovalRequest } from "@polaris/protocol";
import type { Harness } from "@polaris/ui";
import type { ReactNode } from "react";
import type { RosterRow } from "../model/subagents.ts";
import { SubagentMoon } from "./subagentRow.tsx";

/** The roster row of the Polaris Subagent asking, found by its own session; null for the lead's. */
export const askingSubagent = (
  request: Pick<ApprovalRequest, "subagent">,
  roster: ReadonlyArray<RosterRow> | undefined
): RosterRow | null => {
  const session = request.subagent?.sessionId;

  if (session === undefined) return null;

  return roster?.find((row) => row.session === session) ?? null;
};

/** The card's Harness: a Polaris Subagent's own once the roster lists it, else the parent's. */
export const askingContext = <C extends { readonly harness: Harness | null }>(
  request: Pick<ApprovalRequest, "subagent">,
  ctx: C & { readonly subagents?: ReadonlyArray<RosterRow> }
): C => {
  const own = askingSubagent(request, ctx.subagents)?.harness ?? null;

  return own === null ? ctx : { ...ctx, harness: own };
};

/** Its moon (once the roster lists it) and name over the card; the card alone for the lead's own. */
export const SubagentApprovalTag = ({
  request,
  roster,
  harness,
  children,
}: {
  readonly request: Pick<ApprovalRequest, "subagent">;
  readonly roster: ReadonlyArray<RosterRow> | undefined;
  /** The parent's Harness, the moon's hue until the roster names the Subagent's own. */
  readonly harness: Harness | null;
  readonly children: ReactNode;
}) => {
  const name = request.subagent?.name;

  if (name === undefined) return children;
  const row = askingSubagent(request, roster);

  return (
    <div className="flex flex-col gap-1.5" data-testid="subagent-approval">
      <div className="flex min-w-0 items-center gap-1.5 px-0.5" data-testid="subagent-approval-tag">
        {row === null ? null : (
          <SubagentMoon
            index={row.index}
            working={row.working}
            harness={row.harness ?? harness}
            className="shrink-0"
          />
        )}
        <span className="text-caption text-text-default min-w-0 truncate font-medium">{name}</span>
      </div>
      {children}
    </div>
  );
};
