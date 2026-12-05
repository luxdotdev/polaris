/**
 * Context for a Fork's first Turn.
 *
 * A Fork never reuses its parent's Harness cursor: the Fork may run a different
 * Harness, and even with the same one, resuming the parent's native session
 * would carry every Turn after the fork point too. The Fork's Harness starts a
 * fresh native session instead, and its first Turn is prefixed with a short
 * account of the parent's conversation up to the fork point: each Turn's prompt
 * and the Harness's last reply, newest kept when the budget runs out. The Turn
 * the user sees keeps their own prompt; only the Harness gets the preamble.
 * The history itself comes from the builder the Aside shares (`aside/builder.ts`).
 */
import type { TurnItem } from "@polaris/protocol";
import { Predicate } from "effect";
import { clip, fitNewest, omittedNote, turnBlock } from "../aside/builder.ts";

/** Characters of earlier conversation to include, at most. */
export const FORK_CONTEXT_BUDGET = 24_000;

export interface ForkedTurn {
  readonly prompt: string;
  /** The Harness's final reply, when it gave one. */
  readonly reply: string | null;
}

/** The last assistant message of a Turn: what the Harness answered in the end. */
export const finalReply = (items: ReadonlyArray<TurnItem> | undefined): string | null => {
  if (items === undefined) return null;

  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!;

    if (Predicate.isTagged(item, "AssistantMessage") && item.text.trim() !== "") return item.text;
  }

  return null;
};

export const forkPreamble = (options: {
  readonly parentTitle: string;
  /** The Turns up to and including the one forked from, oldest first. */
  readonly turns: ReadonlyArray<ForkedTurn>;
  /** The Fork works in its own Worktree created at the forked Turn's checkpoint. */
  readonly ownWorktree: boolean;
  readonly prompt: string;
}): string => {
  const last = options.turns.length - 1;

  const { kept, omitted } = fitNewest(
    options.turns.length,
    (newest) => {
      const turn = options.turns[last - newest]!;

      return turnBlock({
        label: `Turn ${last - newest + 1}`,
        prompt: turn.prompt,
        reply: turn.reply,
      });
    },
    FORK_CONTEXT_BUDGET
  );

  const where = options.ownWorktree
    ? "The working directory is a new git worktree holding the files exactly as they were right after the last Turn below."
    : "The working directory is shared with that session, so files may have changed since.";

  return [
    `[Context from Polaris] This session is a fork of the session "${clip(options.parentTitle, 200)}". You have not seen its conversation, so here it is for context. ${where}`,
    "",
    "<earlier-conversation>",
    ...(omitted > 0 ? [...omittedNote(omitted), ""] : []),
    kept.toReversed().join("\n\n"),
    "</earlier-conversation>",
    "",
    "The user's new request follows.",
    "",
    options.prompt,
  ].join("\n");
};
