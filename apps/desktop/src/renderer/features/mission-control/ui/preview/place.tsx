/**
 * The preview of what Review holds (ENG-1365) and of the rows inside a session or Workspace
 * (ENG-1370): what the row is, where, and a finding's reason or a Turn's prompt in full.
 */
import type { ReactNode } from "react";
import type { InsideItem, ReviewItem } from "../../model/types.ts";
import { rowDetail, rowMeta } from "../copy.ts";
import { Kicker, Meta } from "./parts.tsx";

export type PlacePreviewItem = ReviewItem | InsideItem;

const REVIEW_KICKER: Readonly<Record<ReviewItem["target"]["kind"], string>> = {
  pull: "Pull request",
  file: "File",
  finding: "Finding",
};

const INSIDE_KICKER: Readonly<Record<InsideItem["kind"], string>> = {
  worktree: "Worktree",
  turn: "Turn",
  "changed-file": "Changed file",
};

/** The body under the title: what the row's one line can't show. */
const bodyOf = (item: PlacePreviewItem): string => {
  if (item.kind === "turn") return item.prompt;

  if (item.kind === "worktree") return item.path;

  if (item.kind === "changed-file") return item.path;

  if (item.target.kind === "finding") return item.target.reason;

  return item.target.kind === "file" ? item.target.path : "";
};

const Body = ({ children, path }: { readonly children: ReactNode; readonly path: boolean }) => (
  <p
    className={
      path
        ? "text-text-subtle font-mono text-[12px] leading-[18px] break-all"
        : "text-body text-text-default break-words whitespace-pre-wrap"
    }
  >
    {children}
  </p>
);

const isPath = (item: PlacePreviewItem) =>
  item.kind === "worktree" ||
  item.kind === "changed-file" ||
  (item.kind === "review" && item.target.kind === "file");

export const PlacePreviewPane = ({ item }: { readonly item: PlacePreviewItem }) => {
  const body = bodyOf(item);

  // A path is shown whole in the body, so the line above it says only the rest.
  const meta = [isPath(item) && item.kind !== "worktree" ? "" : rowDetail(item), rowMeta(item, 0)]
    .filter((part) => part !== "")
    .join(" · ");

  return (
    <div className="p-panel gap-panel flex flex-col" data-testid="place-preview">
      <div className="flex flex-col gap-1.5">
        <Kicker>
          {item.kind === "review" ? REVIEW_KICKER[item.target.kind] : INSIDE_KICKER[item.kind]}
        </Kicker>
        <h3 className="text-heading-sm text-text-strong break-words">{item.title}</h3>
        {meta === "" ? null : <Meta>{meta}</Meta>}
      </div>
      {body === "" || body === item.title ? null : <Body path={isPath(item)}>{body}</Body>}
    </div>
  );
};
