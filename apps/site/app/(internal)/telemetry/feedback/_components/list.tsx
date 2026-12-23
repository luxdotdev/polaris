/** The Feedback index: recent Feedback, each linked to its own page and its Linear issue. */
import type { FeedbackRecord } from "@polaris/feedback";
import { feedbackAdminPath } from "../../../../api/feedback/_lib/adminUrl";
import { fmtAge, fmtInt } from "../../_components/format";
import { Panel, Table, type Column } from "../../_components/ui";
import { RECENT_DAYS, type FeedbackIndex, type RecentFeedback } from "../_lib/recent";
import { withoutBidi } from "../_lib/text";
import { FeedbackFrame } from "./frame";
import { fmtUtc } from "./view";

function firstLine(text: string): string {
  const [line = ""] = withoutBidi(text).split(/\r?\n/);

  return line.trim() || "No text";
}

function kindLabel({ classification, status }: FeedbackRecord): string {
  if (classification === null) return status === "failed" ? "Triage failed" : "Not classified";

  return classification.spam ? "Spam" : classification.kind;
}

const columns = (now: number): ReadonlyArray<Column<FeedbackRecord>> => [
  {
    label: "Feedback",
    cell: ({ id, text }) => (
      <a
        className="block max-w-[180px] truncate underline-offset-2 hover:underline sm:max-w-[380px]"
        href={feedbackAdminPath(id)}
      >
        {firstLine(text)}
      </a>
    ),
  },
  { label: "Kind", cell: kindLabel },
  { label: "Area", cell: ({ classification }) => classification?.area ?? "None" },
  {
    label: "Linear",
    cell: ({ linear }) =>
      linear === null ? (
        "None"
      ) : (
        <a className="underline" href={linear.issueUrl}>
          {linear.issueId}
        </a>
      ),
  },
  {
    label: "Age",
    numeric: true,
    cell: ({ receivedAt }) => (
      <time dateTime={receivedAt} title={fmtUtc(receivedAt)}>
        {fmtAge(now - Date.parse(receivedAt))}
      </time>
    ),
  },
];

function caption({ records, total, unreadable }: RecentFeedback): string {
  const read = records.length + unreadable;

  return [
    `Last ${RECENT_DAYS} days`,
    ...(total > read ? [`newest ${fmtInt(read)} of ${fmtInt(total)}`] : []),
    ...(unreadable > 0 ? [`${fmtInt(unreadable)} couldn’t be read`] : []),
  ].join(" · ");
}

function Contents({ index, now }: { readonly index: FeedbackIndex; readonly now: number }) {
  if (index.kind === "ready")
    return (
      <Panel title="Recent feedback" caption={caption(index)}>
        <Table
          columns={columns(now)}
          rows={index.records}
          rowKey={({ id }) => id}
          empty={`No feedback in the last ${RECENT_DAYS} days.`}
        />
      </Panel>
    );

  return (
    <Panel title="Recent feedback">
      <p className="text-body text-text-subtle">
        {index.kind === "failed"
          ? "Couldn’t read feedback storage. Reload the page to try again."
          : "Feedback storage isn’t configured. Set the FEEDBACK_R2_ variables."}
      </p>
    </Panel>
  );
}

export function FeedbackList({
  index,
  now,
}: {
  readonly index: FeedbackIndex;
  readonly now: number;
}) {
  return (
    <FeedbackFrame>
      <Contents index={index} now={now} />
    </FeedbackFrame>
  );
}
