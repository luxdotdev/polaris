/**
 * Turn Work (CONTEXT.md): with "Collapse finished work" on, a finished Turn's rows other than
 * its prompt, steers, Visualizations and final replies collapse behind one line, "Worked for
 * 2m 14s"; work after a steer has its own, "Continued for 1m". A Turn still working, or that
 * failed or was interrupted, keeps its rows; one the Harness started joins the line once done.
 */
import type { TurnItem } from "@polaris/protocol";
import { Match } from "effect";
import { entriesInStartOrder, type TurnView } from "../../../store/sessionModel.ts";
import type { Row } from "./conversation.ts";
import { finalReplies, type ReplyStep } from "./finalReplies.ts";
import { formatElapsed } from "./format.ts";
import { isIdleCompaction } from "./idleCompaction.ts";
import { polarisTool } from "./runs.ts";
import type { Source } from "./sources/index.ts";
import { openingView, sameViews, type TurnGroup } from "./turnGroups.ts";
import { isMessageUser } from "./watchRuns.ts";

/** The line a stretch of finished work collapses behind. */
export interface TurnWork {
  /** The shown Turn it is in. */
  readonly turnId: string;
  /** "Worked for 2m 14s", or "Continued for 1m 2s" after a steer. */
  readonly label: string;
  readonly open: boolean;
  /** It stands where the agent's side begins, so it carries the avatar. */
  readonly lead: boolean;
  readonly sources?: ReadonlyArray<Source> | undefined;
}

export interface WorkFolds {
  /** What the user chose, by the line's key: true opened, false collapsed. */
  readonly chosen: ReadonlyMap<string, boolean>;
  /** Daemon Turns that finished while the user was reading them: they stay open. */
  readonly held: ReadonlySet<string>;
}

type ItemRow = Extract<Row, { readonly kind: "item" }>;

const HOUSEKEEPING_TOOLS = new Set([
  "TodoWrite",
  "TaskCreate",
  "TaskUpdate",
  "TaskStop",
  "KillShell",
  "update_plan",
]);

const HOUSEKEEPING_POLARIS = new Set(["claim", "forget", "notify", "remember"]);

const isHousekeeping = (name: string) =>
  HOUSEKEEPING_TOOLS.has(name) || HOUSEKEEPING_POLARIS.has(polarisTool(name) ?? "");

const stepsOfItem = (item: TurnItem): ReadonlyArray<ReplyStep> =>
  Match.value(item).pipe(
    Match.tags({
      AssistantMessage: ({ id, text, folded }): ReadonlyArray<ReplyStep> =>
        folded === true || text.trim() === "" ? [] : [{ kind: "reply", id, text }],
      UserMessage: (): ReadonlyArray<ReplyStep> => [{ kind: "steer" }],
      Reasoning: (): ReadonlyArray<ReplyStep> => [],
      Plan: (): ReadonlyArray<ReplyStep> => [{ kind: "housekeeping" }],
      ToolCall: ({ name }): ReadonlyArray<ReplyStep> => [
        { kind: isHousekeeping(name) ? "housekeeping" : "work" },
      ],
    }),
    Match.orElse((): ReadonlyArray<ReplyStep> => [{ kind: "work" }])
  );

const itemsOf = (view: TurnView): ReadonlyArray<TurnItem> =>
  entriesInStartOrder(view).flatMap((entry) => {
    const item = entry.kind === "completed" ? entry.item : entry.live.item;

    return item === null ? [] : [item];
  });

/** A finished Turn whose work collapses; idle compaction is a line of its own, never work. */
const collapses = ({ turn }: TurnView) => turn.status === "completed" && !isIdleCompaction(turn);

interface Finished {
  /** The Daemon Turns whose work collapses, by id, with when each ended (ms). */
  readonly ends: ReadonlyMap<string, number>;
  /** Messages that stay: the final replies, and what a Navigator said through `message_user`. */
  readonly kept: ReadonlySet<string>;
  /** Time every ended Turn ran, waits between them left out; NaN when one has no times. */
  readonly workedMs: number;
}

const millis = (iso: string | null) => (iso === null ? Number.NaN : Date.parse(iso));

interface Cached {
  readonly views: ReadonlyArray<TurnView>;
  readonly finished: Finished;
}

/** Keyed by the opening Turn, so a streaming Turn never walks the finished ones again. */
const finishedCache = new WeakMap<TurnView, Cached>();

const finishedOf = (group: TurnGroup): Finished => {
  const { views } = group;
  const hit = finishedCache.get(openingView(group));

  if (hit !== undefined && sameViews(hit.views, views)) return hit.finished;
  const done = views.filter(collapses);

  const steps = done.flatMap((view, n): ReadonlyArray<ReplyStep> => [
    ...(n === 0 ? [] : [{ kind: "report" as const }]),
    ...itemsOf(view).flatMap(stepsOfItem),
  ]);

  const said = done.flatMap((view) => itemsOf(view).filter(isMessageUser));

  const finished = {
    ends: new Map(done.map(({ turn }): [string, number] => [turn.id, millis(turn.endedAt)])),
    kept: new Set([...finalReplies(steps), ...said.map((call) => call.id)]),
    workedMs: views
      .filter(({ turn }) => turn.status !== "working" && !isIdleCompaction(turn))
      .reduce((sum, { turn }) => sum + millis(turn.endedAt) - millis(turn.startedAt), 0),
  };

  finishedCache.set(openingView(group), { views, finished });

  return finished;
};

const isSteer = (row: Row) =>
  row.kind === "item" && row.entry.kind === "item" && row.entry.item.kind === "user";

const itemStays = ({ entry }: ItemRow, kept: ReadonlySet<string>): boolean => {
  if (entry.kind === "subagent") return entry.card.subagent.status === "working";

  if (entry.kind !== "item") return false;
  const { item } = entry;

  if (item.kind === "message") return kept.has(item.id);

  return (
    item.kind === "user" ||
    item.kind === "error" ||
    (item.kind === "tool" && item.visualization !== null)
  );
};

/** The Daemon Turn whose work the row is; null for a row that stays in view. */
const workOf = (row: Row, { ends, kept }: Finished): string | null => {
  if (row.kind === "trigger") return !row.opensTurn && ends.has(row.partId) ? row.partId : null;

  if (row.kind === "approval") {
    const { turnId } = row.request;

    return (row.settled !== null || row.wrote !== null) && ends.has(turnId) ? turnId : null;
  }

  return row.kind === "item" && ends.has(row.partId) && !itemStays(row, kept) ? row.partId : null;
};

interface Stretch {
  readonly key: string;
  /** The steer that began it; null for the Turn's first. */
  readonly steer: ItemRow | null;
  readonly rows: Array<Row>;
}

/** The rows after the opening one, cut at each steer (which leads its stretch). */
const stretchesOf = (turnId: string, rows: ReadonlyArray<Row>): ReadonlyArray<Stretch> => {
  const stretches: Array<Stretch> = [{ key: `work:${turnId}`, steer: null, rows: [] }];

  for (const row of rows) {
    if (row.kind === "item" && isSteer(row))
      stretches.push({ key: `work:${row.key}`, steer: row, rows: [] });
    else stretches.at(-1)?.rows.push(row);
  }

  return stretches;
};

const lasted = (verb: string, ms: number) =>
  Number.isNaN(ms) ? verb : `${verb} for ${formatElapsed(ms)}`;

/** From the steer to the next one, else to the end of the Turn it landed in. */
const continuedMs = (steer: ItemRow, next: ItemRow | null, { ends }: Finished) => {
  const until = next?.partId === steer.partId ? millis(next.startedAt) : ends.get(steer.partId);

  return (until ?? Number.NaN) - millis(steer.startedAt);
};

const followers = new WeakMap<ItemRow, Row>();

/** The row without the avatar and sources its line now carries; the same object each time. */
const following = (row: ItemRow): Row => {
  const hit = followers.get(row);

  if (hit !== undefined) return hit;
  const plain: Row = { ...row, lead: false, sources: undefined };

  followers.set(row, plain);

  return plain;
};

const collapseStretch = (
  { key, rows }: Stretch,
  turnId: string,
  label: string,
  finished: Finished,
  { chosen, held }: WorkFolds
): ReadonlyArray<Row> => {
  const choice = chosen.get(key);

  const hidden = (row: Row) => {
    const part = workOf(row, finished);

    return part !== null && !(choice ?? held.has(part));
  };

  if (rows.every((row) => workOf(row, finished) === null)) return rows;
  const lead = rows.find((row): row is ItemRow => row.kind === "item" && row.lead);
  const shown = rows.filter((row) => !hidden(row));

  return [
    {
      kind: "work",
      key,
      turnId,
      label,
      open: shown.length === rows.length,
      lead: lead !== undefined,
      sources: lead?.sources,
    },
    ...shown.map((row) => (row === lead ? following(lead) : row)),
  ];
};

/** An open Turn's rows with its finished work collapsed; the same rows when it has none. */
export const collapseWork = (
  group: TurnGroup,
  rows: ReadonlyArray<Row>,
  folds: WorkFolds
): ReadonlyArray<Row> => {
  const [opening, ...rest] = rows;
  const finished = finishedOf(group);

  if (opening === undefined || opening.kind === "summary" || finished.ends.size === 0) return rows;
  const stretches = stretchesOf(group.id, rest);

  return [
    opening,
    ...stretches.flatMap((stretch, n) => {
      const { steer } = stretch;

      const label =
        steer === null
          ? lasted("Worked", finished.workedMs)
          : lasted("Continued", continuedMs(steer, stretches[n + 1]?.steer ?? null, finished));

      return [
        ...(steer === null ? [] : [steer]),
        ...collapseStretch(stretch, group.id, label, finished, folds),
      ];
    }),
  ];
};

/** The line `rowKey` is behind, to open before showing it (find); null when it is in view. */
export const lineHiding = (
  group: TurnGroup,
  rows: ReadonlyArray<Row>,
  rowKey: string
): string | null => {
  const finished = finishedOf(group);

  const stretch = stretchesOf(group.id, rows.slice(1)).find(({ rows: own }) =>
    own.some((row) => row.key === rowKey && workOf(row, finished) !== null)
  );

  return stretch?.key ?? null;
};
