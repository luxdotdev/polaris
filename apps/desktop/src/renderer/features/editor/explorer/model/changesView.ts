/**
 * What the explorer's body shows under Files / Changes (04-6), from every input at once. The
 * Host's Connection State only dims it: an away Host keeps the last view, commit panel included.
 */
import { Data } from "effect";
import type { GitFacts } from "../data/store.ts";

export type ChangesView = Data.TaggedEnum<{
  Files: Record<never, never>;
  /** git's facts aren't known yet. */
  Reading: Record<never, never>;
  /** The first read of git's facts failed; a later tick reads again. */
  Unreadable: { readonly message: string };
  NotRepository: Record<never, never>;
  /** No `git.write`: the flat list, which may be empty. */
  ReadOnly: { readonly empty: boolean };
  /** `git.write`: the Commit box, Staged and Changes (GitPanel decides within). */
  Commit: { readonly git: GitFacts };
}>;

export const ChangesView = Data.taggedEnum<ChangesView>();

export interface ChangesInput {
  readonly view: "files" | "changes";
  /** The Host's capabilities include `git.write`, as last known: kept while it's away. */
  readonly gitWrite: boolean;
  readonly git: GitFacts | "none" | null;
  readonly gitFailure: string | null;
  /** Rows in the read-only list (changeRows). */
  readonly changed: number;
}

export const changesViewOf = (input: ChangesInput): ChangesView => {
  if (input.view === "files") return ChangesView.Files();
  const { git } = input;

  if (git === null)
    return input.gitFailure === null
      ? ChangesView.Reading()
      : ChangesView.Unreadable({ message: input.gitFailure });

  if (git === "none") return ChangesView.NotRepository();

  return input.gitWrite
    ? ChangesView.Commit({ git })
    : ChangesView.ReadOnly({ empty: input.changed === 0 });
};
