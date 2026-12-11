/**
 * Which body the Editor pane shows (05-9): a log tab, a diff tab, the active file, or no file.
 * The Save changes prompt sits beside the body, so it opens over whichever one shows.
 */
import { Data } from "effect";
import type { ReactNode } from "react";
import type { DiffTab } from "../diff/index.ts";
import type { LogTab } from "../status/logTabs.ts";
import { CloseDialog } from "./CloseDialog.tsx";

export type PaneView = Data.TaggedEnum<{
  Log: { readonly tab: LogTab };
  Diff: { readonly tab: DiffTab };
  File: { readonly path: string };
  NoFile: Record<never, never>;
}>;

export const PaneView = Data.taggedEnum<PaneView>();

export interface PaneInput {
  /** The Workspace's active log tab, if one is active. */
  readonly log: LogTab | undefined;
  readonly diff: DiffTab | undefined;
  /** The active file tab's path; null with no file tabs. */
  readonly file: string | null;
}

/** A log wins over a diff, and either over the active file. */
export const paneOf = ({ log, diff, file }: PaneInput): PaneView => {
  if (log !== undefined) return PaneView.Log({ tab: log });

  if (diff !== undefined) return PaneView.Diff({ tab: diff });

  return file === null ? PaneView.NoFile() : PaneView.File({ path: file });
};

export interface PaneFrameProps {
  readonly view: PaneView;
  readonly hostKey: string;
  readonly workspaceId: string;
  readonly body: {
    readonly Log: (tab: LogTab) => ReactNode;
    readonly Diff: (tab: DiffTab) => ReactNode;
    readonly File: (path: string) => ReactNode;
    readonly NoFile: () => ReactNode;
  };
}

export const PaneFrame = ({ view, hostKey, workspaceId, body }: PaneFrameProps) => (
  <>
    {PaneView.$match(view, {
      Log: ({ tab }) => body.Log(tab),
      Diff: ({ tab }) => body.Diff(tab),
      File: ({ path }) => body.File(path),
      NoFile: () => body.NoFile(),
    })}
    <CloseDialog hostKey={hostKey} workspaceId={workspaceId} />
  </>
);
