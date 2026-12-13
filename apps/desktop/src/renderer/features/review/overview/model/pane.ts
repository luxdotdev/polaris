/**
 * What the centre pane shows beside Changes (ADR 0145): one function over the subject, the tab
 * and the pull request's detail, so a failed or loading detail is a view and never a blank (08-10).
 */
import { Data } from "effect";
import type { IpcError } from "../../../../../shared/api.ts";
import type { PullDetailView } from "../../../../../shared/github.ts";
import type { PullDetail } from "../../data/pullDetail.ts";
import type { TabId } from "./tabs.ts";

export interface PaneInput {
  readonly subject: "pull" | "session";
  readonly tab: TabId;
  readonly detail: PullDetail;
}

export type PaneView = Data.TaggedEnum<{
  /** Changes is up: the diff panel shows alone. */
  Changes: Record<never, never>;
  SessionOverview: Record<never, never>;
  ReadingPull: Record<never, never>;
  PullUnreadable: { readonly error: IpcError };
  PullTab: {
    readonly tab: "overview" | "conversation" | "commits" | "checks";
    readonly detail: PullDetailView;
  };
}>;

export const PaneView = Data.taggedEnum<PaneView>();

export const paneViewOf = ({ subject, tab, detail }: PaneInput): PaneView => {
  if (tab === "changes") return PaneView.Changes();

  if (subject === "session") return PaneView.SessionOverview();

  if (detail.kind === "loading") return PaneView.ReadingPull();

  if (detail.kind === "failed") return PaneView.PullUnreadable({ error: detail.error });

  return PaneView.PullTab({ tab, detail: detail.detail });
};
