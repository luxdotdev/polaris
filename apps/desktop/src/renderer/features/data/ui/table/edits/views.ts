/**
 * What a Table tab's edits show (03-4, ADR 0145): the footer, the remote confirm and the close
 * dialog, each decided once from the commit's state, what is staged and whether it can be sent.
 */
import { Data } from "effect";
import type { IpcError } from "../../../../../../shared/api.ts";
import type { CommitState } from "./commitFlow.ts";
import type { StagedCount } from "./staged.ts";

export type Footer = Data.TaggedEnum<{
  Nothing: Record<never, never>;
  ReadOnly: { readonly reason: string };
  Committed: { readonly count: StagedCount };
  /** `hold` says why Commit is off; null when it commits. */
  Staged: {
    readonly count: StagedCount;
    readonly committing: boolean;
    readonly hold: string | null;
    /** The last commit's error, shown above the footer while its edits stay staged. */
    readonly failed: IpcError | null;
  };
}>;

export const Footer = Data.taggedEnum<Footer>();

export interface FooterInput {
  readonly commit: CommitState;
  readonly readOnly: string | null;
  /** Everything staged, sendable or not. */
  readonly staged: StagedCount;
  /** What a commit would send now. */
  readonly send: StagedCount;
  /** Staged cells the database changed since: Commit waits for each to be answered. */
  readonly changed: number;
  /** The tab has a commit target (the source is listed and writable, the rows read). */
  readonly target: boolean;
}

export const HELD_BY_CONFLICT = "Overwrite or drop each conflict to commit";

export const NOTHING_SENDABLE = "None of these changes can be sent as they are; see the list above";

export const NO_TARGET = "The table is still loading";

const holdOf = (input: FooterInput): string | null => {
  if (input.commit.status === "committing") return "A commit is on its way";

  if (input.changed > 0) return HELD_BY_CONFLICT;

  if (input.send.changes === 0) return NOTHING_SENDABLE;

  return input.target ? null : (input.readOnly ?? NO_TARGET);
};

export const footerOf = (input: FooterInput): Footer => {
  if (input.staged.changes === 0) {
    if (input.readOnly !== null) return Footer.ReadOnly({ reason: input.readOnly });

    return input.commit.status === "committed"
      ? Footer.Committed({ count: input.commit.count })
      : Footer.Nothing();
  }

  return Footer.Staged({
    count: input.send.changes > 0 ? input.send : input.staged,
    committing: input.commit.status === "committing",
    hold: holdOf(input),
    failed: input.commit.status === "failed" ? input.commit.error : null,
  });
};

export type ConfirmView = Data.TaggedEnum<{
  None: Record<never, never>;
  Shown: Record<never, never>;
  /** Asked for edits that no longer need it (the source or the rows sent changed): cancelled. */
  Lost: Record<never, never>;
}>;

export const ConfirmView = Data.taggedEnum<ConfirmView>();

/** The remote confirm, while what a commit would send now still asks for one (`needsConfirm`). */
export const confirmOf = (commit: CommitState["status"], asks: boolean): ConfirmView => {
  if (commit !== "confirming") return ConfirmView.None();

  return asks ? ConfirmView.Shown() : ConfirmView.Lost();
};

export type CloseView = Data.TaggedEnum<{
  Hidden: Record<never, never>;
  Committing: Record<never, never>;
  /** Asked, and nothing is left staged: the tab closes. */
  Close: Record<never, never>;
  Discard: {
    readonly count: StagedCount;
    /** What the commit made of it while the close waited, when it was asked during one. */
    readonly failed: IpcError | null;
    readonly committed: StagedCount | null;
    /** Staged cells the database refused as changed or gone, each waiting for its answer. */
    readonly conflicts: number;
  };
}>;

export const CloseView = Data.taggedEnum<CloseView>();

export interface CloseInput {
  /** The user asked to close this session's tab, and it is still open. */
  readonly asked: boolean;
  readonly commit: CommitState;
  readonly staged: StagedCount;
  /** Staged cells marked by a conflict (`markConflicts`). */
  readonly conflicts: number;
}

export const closeOf = ({ asked, commit, staged, conflicts }: CloseInput): CloseView => {
  if (!asked) return CloseView.Hidden();

  if (commit.status === "committing") return CloseView.Committing();

  if (staged.changes === 0) return CloseView.Close();

  return CloseView.Discard({
    count: staged,
    failed: commit.status === "failed" ? commit.error : null,
    committed: commit.status === "committed" ? commit.count : null,
    conflicts,
  });
};
