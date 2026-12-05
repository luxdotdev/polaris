/**
 * The history builder Fork (`engine/fork.ts`) and the Aside (`history.ts`) share: one
 * block of text per Turn, the newest kept when the budget runs out (ADR 0125).
 */

/** Characters of one prompt or reply, at most. */
export const PART_LIMIT = 2_000;

/** `text` trimmed and cut to `limit` characters, an ellipsis marking the cut. */
export const clip = (text: string, limit = PART_LIMIT): string => {
  const trimmed = text.trim();

  return trimmed.length > limit ? `${trimmed.slice(0, limit - 1)}…` : trimmed;
};

/** `text` on one line, whitespace folded, cut to `limit`. */
export const oneLine = (text: string, limit: number): string =>
  clip(text.replaceAll(/\s+/g, " "), limit);

/** One Turn's block: its label, the user's prompt, then a reply or the activity lines. */
export const turnBlock = (turn: {
  readonly label: string;
  readonly prompt: string | null;
  readonly reply?: string | null;
  readonly activity?: ReadonlyArray<string>;
  /** Characters of the reply, at most; Fork keeps `PART_LIMIT`. */
  readonly replyLimit?: number;
}): string =>
  [
    turn.label,
    ...(turn.prompt === null ? [] : [`User: ${clip(turn.prompt) || "(no prompt recorded)"}`]),
    ...(turn.reply === undefined
      ? []
      : [
          `Assistant: ${turn.reply === null ? "(no reply recorded)" : clip(turn.reply, turn.replyLimit)}`,
        ]),
    ...(turn.activity ?? []),
  ].join("\n");

export interface FittedHistory {
  /** The blocks kept, newest first. */
  readonly kept: ReadonlyArray<string>;
  /** How many older blocks were left out. */
  readonly omitted: number;
}

/**
 * The newest of `count` blocks that fit in `budget` characters; `block(0)` is the newest.
 * The newest is always kept, and the first block that doesn't fit ends the run.
 */
export const fitNewest = (
  count: number,
  block: (newest: number) => string,
  budget: number
): FittedHistory => {
  const kept: Array<string> = [];
  let used = 0;

  for (let i = 0; i < count; i++) {
    const text = block(i);

    if (used + text.length > budget && kept.length > 0) return { kept, omitted: count - i };

    kept.push(text);
    used += text.length;
  }

  return { kept, omitted: 0 };
};

export const omittedNote = (omitted: number): ReadonlyArray<string> =>
  omitted > 0 ? [`(${omitted} earlier Turn${omitted === 1 ? "" : "s"} omitted)`] : [];
