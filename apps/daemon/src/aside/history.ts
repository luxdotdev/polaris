/**
 * An Aside's view of its Agent Session (ADR 0125): the Turn in flight first, with the agent's
 * text so far and a line per Tool Call, then earlier Turns newest first, under a budget.
 * With a mark from the previous question, what happened since is set apart as new.
 */
import { inStartOrder, type Turn, type TurnId, type TurnItem } from "@polaris/protocol";
import { finalReply } from "../engine/fork.ts";
import { activityLine, MESSAGE_LIMIT } from "./activity.ts";
import { clip, omittedNote, turnBlock } from "./builder.ts";

/** Characters of session history an Aside's prompt carries, at most. */
export const ASIDE_HISTORY_BUDGET = 48_000;

/**
 * Where the session stood at an Aside question: its latest Turn's `index` and how many
 * items that Turn had (in stored order). Take it with `asideMark` when the question is asked.
 */
export interface AsideMark {
  readonly turnIndex: number;
  readonly itemCount: number;
}

export interface AsideHistoryOptions {
  /** The session's Turns, in any order; `SessionRecord.turns` or `EventStore.readTurns`. */
  readonly turns: ReadonlyArray<Turn>;
  /** Their items as `EventStore.readTurnItems` returns them, in stored order. */
  readonly items: ReadonlyMap<TurnId, ReadonlyArray<TurnItem>>;
  /** The mark of the previous Aside question; activity after it is shown as new. */
  readonly since?: AsideMark | null;
  readonly budget?: number;
}

/** The mark to keep with a question, so the next one can say what happened since. */
export const asideMark = (
  turns: ReadonlyArray<Turn>,
  items: ReadonlyMap<TurnId, ReadonlyArray<TurnItem>>
): AsideMark | null => {
  const latest = turns.reduce<Turn | null>(
    (a, t) => (a === null || t.index > a.index ? t : a),
    null
  );

  return latest === null
    ? null
    : { turnIndex: latest.index, itemCount: items.get(latest.id)?.length ?? 0 };
};

/** One part of a Turn as the Aside shows it: all of it, or the items before or after the mark. */
interface Part {
  readonly turn: Turn;
  readonly items: ReadonlyArray<TurnItem>;
  /** The items after the mark of a Turn the previous question already saw. */
  readonly continued: boolean;
  readonly isNew: boolean;
}

const splitAtMark = (
  turn: Turn,
  items: ReadonlyArray<TurnItem>,
  since: AsideMark | null
): ReadonlyArray<Part> => {
  if (since === null || turn.index < since.turnIndex)
    return [{ turn, items, continued: false, isNew: false }];

  if (turn.index > since.turnIndex) return [{ turn, items, continued: false, isNew: true }];
  const after = items.slice(since.itemCount);
  const before = { turn, items: items.slice(0, since.itemCount), continued: false, isNew: false };

  return after.length === 0
    ? [before]
    : [{ turn, items: after, continued: true, isNew: true }, before];
};

/** Characters of one activity line, at most: a whole assistant message and its label. */
const LINE_LIMIT = MESSAGE_LIMIT + 100;

/** Transcript text can't open or close the history's own tags (or any other). */
export const escapeTags = (text: string): string =>
  text.replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const stepsNote = (omitted: number): string =>
  `(${omitted} earlier step${omitted === 1 ? "" : "s"} omitted)`;

/** Activity lines, the newest kept so the lines and their note fit in `budget`. */
const recentActivity = (items: ReadonlyArray<TurnItem>, budget: number): ReadonlyArray<string> => {
  const lines = inStartOrder(items)
    .flatMap((item) => activityLine(item) ?? [])
    .map((line) => clip(escapeTags(line), LINE_LIMIT));

  const room = budget - stepsNote(lines.length).length - 1;
  let kept = 0;
  let used = 0;

  while (kept < lines.length && used + lines[lines.length - 1 - kept]!.length + 1 <= room) {
    used += lines[lines.length - 1 - kept]!.length + 1;
    kept++;
  }

  const omitted = lines.length - kept;

  return [...(omitted > 0 ? [stepsNote(omitted)] : []), ...lines.slice(lines.length - kept)];
};

/** The Turn in flight and new Turns show their activity; earlier ones their prompt and reply. */
const partBlock = (part: Part, limit: number): string => {
  const working = part.turn.status === "working";
  const label = `Turn ${part.turn.index + 1}${working ? " (in progress)" : ""}${part.continued ? ", continued" : ""}`;
  const prompt = part.continued ? null : escapeTags(part.turn.prompt);

  if (!working && !part.isNew) {
    const reply = finalReply(part.items);

    return clip(
      turnBlock({
        label,
        prompt,
        reply: reply === null ? null : escapeTags(reply),
        replyLimit: MESSAGE_LIMIT,
      }),
      limit
    );
  }

  const head = turnBlock({ label, prompt });
  const activity = recentActivity(part.items, limit - head.length - 1);

  return clip(
    turnBlock({ label, prompt, activity: activity.length > 0 ? activity : ["(no activity yet)"] }),
    limit
  );
};

const section = (tag: string, blocks: ReadonlyArray<string>) =>
  [`<${tag}>`, ...blocks, `</${tag}>`].join("\n\n");

/** The history with the newest `kept` parts; the rest are counted as omitted. */
const render = (
  parts: ReadonlyArray<Part>,
  blocks: ReadonlyArray<string>,
  kept: number,
  since: boolean
): string => {
  const fresh = parts.slice(0, kept).filter((part) => part.isNew).length;
  const earlier = [...blocks.slice(fresh, kept), ...omittedNote(parts.length - kept)];

  if (!since) return section("session-history", earlier);

  return [
    section("since-last-question", fresh > 0 ? blocks.slice(0, fresh) : ["(nothing new)"]),
    section("before-last-question", earlier),
  ].join("\n\n");
};

/** The Aside's history of a session, for its runner's prompt (ADR 0125); never over `budget`. */
export const asideHistory = (options: AsideHistoryOptions): string => {
  const budget = options.budget ?? ASIDE_HISTORY_BUDGET;
  const since = options.since ?? null;

  const parts = options.turns
    .filter((turn) => turn.idleCompaction !== true)
    .toSorted((a, b) => b.index - a.index)
    .flatMap((turn) => splitAtMark(turn, options.items.get(turn.id) ?? [], since));

  const blocks = parts.map((part) => partBlock(part, Math.floor(budget / 2)));
  const draw = (kept: number) => render(parts, blocks, kept, since !== null);
  let kept = 0;
  let used = draw(0).length;

  while (kept < blocks.length && used + blocks[kept]!.length + 2 <= budget) {
    used += blocks[kept]!.length + 2;
    kept++;
  }

  let text = draw(kept);

  while (text.length > budget && kept > 0) text = draw(--kept);

  return text.slice(0, budget);
};
