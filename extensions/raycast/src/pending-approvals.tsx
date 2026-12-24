/** Every approval waiting on you, oldest first, with what the agent wants to do. */
import { Action, ActionPanel, List } from "@raycast/api";
import { useState } from "react";
import { ApprovalActions } from "./components/ApprovalActions.tsx";
import { HostDropdown, hostFilterOf } from "./components/HostDropdown.tsx";
import { approvalMarkdown } from "./lib/approvals.ts";
import { sessionLink } from "./lib/links.ts";
import { plain } from "./lib/markdown.ts";
import { type ApprovalRow, approvalRows } from "./lib/rows.ts";
import { usePolaris, withPolaris } from "./polaris.tsx";

const KIND_LABEL = {
  command: "Command",
  "file-change": "File change",
  tool: "Tool call",
  question: "Question",
  // The SDK doesn't announce `approval.secret`, so a Daemon never sends one.
  secret: "Secret",
  // The SDK doesn't announce `computer-use` either.
  app: "App",
  "headed-input": "Headed input",
  "computer-use": "Computer use",
  grant: "Grant",
} as const;

const markdownOf = ({ approval, session }: ApprovalRow) =>
  [
    approvalMarkdown(approval),
    plain(`${session.entry.session.title} · ${session.workspaceName} · ${session.hostName}`),
  ].join("\n\n");

const Actions = (props: { readonly row: ApprovalRow }) => {
  const { approval, session } = props.row;
  const sessionId = session.entry.session.id;

  return (
    <ActionPanel>
      <Action.Open
        title="Open in Polaris"
        icon="icon.png"
        target={sessionLink(session.hostId, sessionId)}
      />
      <ApprovalActions row={session} approval={approval} always />
      <Action.CopyToClipboard title="Copy Session ID" content={sessionId} />
    </ActionPanel>
  );
};

const PendingApprovals = () => {
  const { views } = usePolaris();
  const [host, setHost] = useState("all");
  const rows = approvalRows(views, hostFilterOf(host, views));

  return (
    <List
      isShowingDetail={rows.length > 0}
      searchBarPlaceholder="Search approvals"
      searchBarAccessory={
        views.length > 1 ? <HostDropdown views={views} onChange={setHost} /> : undefined
      }
    >
      <List.EmptyView
        title="Nothing needs you"
        description="Approvals appear here as agent sessions ask."
      />
      {rows.map((row) => (
        <List.Item
          key={row.key}
          title={row.approval.title}
          keywords={[
            row.session.entry.session.title,
            row.session.workspaceName,
            row.session.hostName,
          ]}
          accessories={[
            { tag: KIND_LABEL[row.approval.kind] },
            { date: new Date(row.approval.openedAt), tooltip: "Asked" },
          ]}
          detail={<List.Item.Detail markdown={markdownOf(row)} />}
          actions={<Actions row={row} />}
        />
      ))}
    </List>
  );
};

export default withPolaris(PendingApprovals);
