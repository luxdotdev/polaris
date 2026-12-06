/**
 * The top of every view's sidebar (ENG-1246): the Workspace name and one caption line, in the
 * same place and type in Orchestrate, Review, Edit, Data, Traces, Requests, Vulnerabilities and Exposure.
 */
import type { ConnectionState } from "@polaris/protocol";
import { BranchIcon, cn } from "@polaris/ui";
import type { ReactElement, ReactNode } from "react";

/** The sidebar's top block: the header, then whatever the view stacks under it. */
export const SidebarTop = ({
  children,
  className,
}: {
  readonly children: ReactNode;
  readonly className?: string;
}) => (
  <div
    className={cn(
      "px-panel pt-panel flex flex-col gap-[calc(var(--spacing-panel)*0.75)]",
      className ?? "pb-1"
    )}
  >
    {children}
  </div>
);

export interface WorkspaceHeaderProps {
  /** The Workspace's name, or the view's own title where it spans Workspaces (Review). */
  readonly name: string;
  /** The line under the name as text, truncated: Host and path, counts. */
  readonly caption?: string | undefined;
  /** The line under the name as a row of parts, in place of `caption` (WhereCaption). */
  readonly where?: ReactNode | undefined;
  /** The full caption on hover, when it is a string that may truncate. */
  readonly captionTitle?: string | undefined;
  /** Trailing buttons, centred on the name and caption so they never move either. */
  readonly actions?: ReactNode | undefined;
  /** Wraps the name and caption, as a menu trigger or a button. */
  readonly wrap?: ((heading: ReactElement) => ReactNode) | undefined;
  /** `span` inside a button, where a heading can't go. */
  readonly as?: "h1" | "span";
  readonly captionTestId?: string | undefined;
}

export const WorkspaceHeader = ({
  name,
  caption,
  where,
  captionTitle,
  actions,
  wrap,
  as: Name = "h1",
  captionTestId,
}: WorkspaceHeaderProps) => {
  const Block = Name === "span" ? "span" : "div";
  const Caption = Name === "span" ? "span" : "p";

  const heading = (
    <Block className="flex min-w-0 flex-1 flex-col gap-0.5 text-left" data-testid="sidebar-heading">
      <Name className="text-heading text-text-strong block min-w-0 truncate" title={name}>
        {name}
      </Name>
      {caption === undefined && where === undefined ? null : (
        <Caption
          className="text-caption text-text-subtle tabular flex min-w-0 items-center gap-1"
          title={captionTitle}
          data-testid={captionTestId}
        >
          {where ?? <span className="min-w-0 truncate">{caption}</span>}
        </Caption>
      )}
    </Block>
  );

  return (
    <div className="flex min-w-0 items-center gap-2" data-testid="workspace-header">
      {wrap === undefined ? heading : wrap(heading)}
      {actions === undefined ? null : (
        <div className="-my-1 flex shrink-0 items-center gap-1">{actions}</div>
      )}
    </div>
  );
};

const AWAY: Partial<Record<ConnectionState, string>> = {
  reconnecting: "Reconnecting",
  offline: "Offline",
  "needs-attention": "Needs attention",
};

/** The caption most views share: the Host, its Connection State when away, then the branch. */
export const WhereCaption = ({
  host,
  state,
  branch,
}: {
  readonly host: string | undefined;
  readonly state?: ConnectionState | undefined;
  readonly branch?: string | null;
}) => {
  const away = state === undefined ? undefined : AWAY[state];

  return (
    <>
      <span className="shrink-0">{host}</span>
      {away === undefined ? null : <span className="shrink-0">· {away}</span>}
      {branch === null || branch === undefined ? null : (
        <>
          <span className="shrink-0" aria-hidden="true">
            ·
          </span>
          <BranchIcon size={12} className="shrink-0" />
          <span className="min-w-0 truncate font-mono" title={branch}>
            {branch}
          </span>
        </>
      )}
    </>
  );
};
