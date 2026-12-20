/**
 * The Changes tab with `git.write` (04-8), from one set of inputs: Clean or the Commit box, what
 * the box allows, and the one note under its button.
 */
import { Data } from "effect";
import { canCommit } from "./stage.ts";
import { type Suggestion, suggestBlock } from "./suggest.ts";

export type CommitNote = Data.TaggedEnum<{
  Running: Record<never, never>;
  CommitFailed: Record<never, never>;
  WriteFailed: Record<never, never>;
  Unsaved: Record<never, never>;
  None: Record<never, never>;
}>;

export const CommitNote = Data.taggedEnum<CommitNote>();

export interface CommitInput {
  readonly message: string;
  readonly staged: number;
  readonly unstaged: number;
  readonly run: "idle" | "running" | "failed";
  readonly suggestion: Suggestion;
  /** Open files under the root have unsaved edits. */
  readonly unsaved: boolean;
}

export interface CommitView {
  /** Nothing staged or changed, and no commit running: "No changes". */
  readonly clean: boolean;
  /** A commit is running: rows and the message lock. */
  readonly committing: boolean;
  readonly writing: boolean;
  /** Commit (the button and ⌘↵) may start. */
  readonly canCommit: boolean;
  /** Why "Write a message" can't start; null when it can. */
  readonly writeBlocked: string | null;
  readonly note: CommitNote;
}

/** The note under the button: a run first, then its failure, then writing's, then unsaved files. */
const noteOf = (input: CommitInput): CommitNote => {
  if (input.run === "running") return CommitNote.Running();

  if (input.run === "failed") return CommitNote.CommitFailed();

  if (input.suggestion.kind === "failed") return CommitNote.WriteFailed();

  return input.unsaved ? CommitNote.Unsaved() : CommitNote.None();
};

export const commitViewOf = (input: CommitInput): CommitView => {
  const committing = input.run === "running";
  const writing = input.suggestion.kind === "writing";

  return {
    clean: input.staged === 0 && input.unstaged === 0 && !committing,
    committing,
    writing,
    canCommit: canCommit(input.message, input.staged, committing) && !writing,
    writeBlocked: suggestBlock(input.staged, committing, input.suggestion),
    note: noteOf(input),
  };
};
