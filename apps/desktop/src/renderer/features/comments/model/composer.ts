/** The composer's labels and the GitHub suggestion block "Suggest change" inserts. */
import { Data } from "effect";
import type { ComposerAnchor } from "../data/store.ts";

/** "Lines 38–39", "Line 41", with "(removed)" for the old side. */
export const anchorLabel = (anchor: Pick<ComposerAnchor, "start" | "end" | "side">) => {
  const lines =
    anchor.start === anchor.end ? `Line ${anchor.start}` : `Lines ${anchor.start}–${anchor.end}`;

  return anchor.side === "old" ? `${lines} (removed)` : lines;
};

/** A fence longer than any backtick run in `code`, so the block can't close early. */
const fence = (code: string) =>
  "`".repeat(Math.max(3, ...[...code.matchAll(/`+/g)].map((run) => run[0].length + 1)));

/** GitHub's suggested-change block, starting from the selected code. */
export const suggestionBlock = (code: string) => {
  const marker = fence(code);

  return `${marker}suggestion\n${code}\n${marker}`;
};

/** "serve.ts:4", "index.html:410–412": an Agent Session comment's place (Paper R8). */
export const placeLabel = (anchor: Pick<ComposerAnchor, "path" | "start" | "end">) => {
  const name = anchor.path.slice(anchor.path.lastIndexOf("/") + 1);

  return anchor.start === anchor.end
    ? `${name}:${anchor.start}`
    : `${name}:${anchor.start}–${anchor.end}`;
};

/** "serve.ts:7 · turn 24": an Agent Session comment's place and its Turn, when known. */
export const sessionPlace = (
  anchor: Pick<ComposerAnchor, "path" | "start" | "end"> & { readonly turn?: number | null }
) =>
  anchor.turn === undefined || anchor.turn === null
    ? placeLabel(anchor)
    : `${placeLabel(anchor)} · turn ${anchor.turn}`;

/** What a change of the diff's selection does to the composer (01-6). */
export type SelectionStep = Data.TaggedEnum<{
  Nothing: Record<never, never>;
  /** Open it there, or move it there with its text. */
  Open: Record<never, never>;
  /** Close an empty composer whose lines were let go. */
  Close: Record<never, never>;
  /** The composer keeps its lines: select them again, so they stay tinted. */
  Retint: Record<never, never>;
}>;

export const SelectionStep = Data.taggedEnum<SelectionStep>();

export interface SelectionInput {
  readonly phase: "closed" | "writing" | "sending";
  /** No text in the composer. */
  readonly empty: boolean;
  /** The new selection against the composer's anchor. */
  readonly selection: "none" | "same" | "other";
}

export const selectionStepOf = ({ phase, empty, selection }: SelectionInput): SelectionStep => {
  if (selection === "same") return SelectionStep.Nothing();

  if (phase === "closed")
    return selection === "none" ? SelectionStep.Nothing() : SelectionStep.Open();

  // While it sends it stays on its lines, so what lands is what was there.
  if (phase === "sending") return SelectionStep.Retint();

  if (selection === "other") return SelectionStep.Open();

  return empty ? SelectionStep.Close() : SelectionStep.Retint();
};

/** Whether the composer's text can go, and why not (01-6). */
export type ComposerSend = Data.TaggedEnum<{
  Ready: Record<never, never>;
  Sending: Record<never, never>;
  Empty: Record<never, never>;
  /** A pull request's comment can't go before GitHub answered with its detail. */
  Unavailable: { readonly reason: string };
}>;

export const ComposerSend = Data.taggedEnum<ComposerSend>();

export interface ComposerSendInput {
  readonly kind: "pull" | "session";
  readonly pull: "loading" | "failed" | "ready";
  readonly sending: boolean;
  readonly empty: boolean;
}

export const composerSendOf = ({ kind, pull, sending, empty }: ComposerSendInput): ComposerSend => {
  if (sending) return ComposerSend.Sending();

  if (kind === "pull" && pull !== "ready")
    return ComposerSend.Unavailable({
      reason: pull === "loading" ? "Loading the pull request" : "The pull request didn’t load",
    });

  return empty ? ComposerSend.Empty() : ComposerSend.Ready();
};
