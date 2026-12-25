/**
 * What an Agent Session's ended Turns left at work (ADR 0153): the Harness Subagents that outlived
 * them, and the commands that may run on. Read for a Teammate, who may not see what those write.
 */
import { harnessTriggered, type Turn, TurnItem } from "@polaris/protocol";
import { Effect, Struct } from "effect";
import type { EventStore } from "../../store/EventStore.ts";
import {
  type Away,
  cutShort,
  mayRunOn,
  outlastsItsTask,
  type PathOf,
  type Worklog,
  workAfter,
  writesUnder,
} from "./evidence.ts";
import { reachesBack, type SessionTurns, type Window, windowOf } from "./neighbours.ts";

export type LeftStore = Pick<
  EventStore["Service"],
  "readTurns" | "readTurn" | "readTurnItems" | "readSubagents" | "lastItems"
>;

export interface Running {
  readonly item: typeof TurnItem.cases.CommandExecution.Type;
  /** From its start; to Infinity unless its Harness reported that it ended. */
  readonly during: Window;
}

/** What one Turn left at work once it ended, and what it may have written before that. */
export interface Left {
  readonly record: SessionTurns;
  readonly turn: Turn;
  /** From the Turn's end until the last of it ended. */
  readonly during: Window;
  /** Its file changes and commands, its Subagents' too, without patches or output. */
  readonly did: ReadonlyArray<TurnItem>;
  readonly subagents: ReadonlyArray<Worklog>;
  readonly commands: ReadonlyArray<Running>;
  /** When the last agent of it that was cut short ended; -Infinity when none was. */
  readonly cutAt: number;
}

/** What was read of ended Turns, while neither their session nor their items have changed. */
export class ReadTurns<A> {
  private readonly kept = new WeakMap<
    SessionTurns,
    Map<string, { readonly last: number; readonly value: A }>
  >();

  get(record: SessionTurns, key: string, last: number): A | undefined {
    const known = this.kept.get(record)?.get(key);

    return known?.last === last ? known.value : undefined;
  }

  keep(record: SessionTurns, key: string, last: number, value: A): void {
    const known =
      this.kept.get(record) ?? new Map<string, { readonly last: number; readonly value: A }>();

    known.set(key, { last, value });
    this.kept.set(record, known);
  }
}

export interface TurnOf {
  readonly record: SessionTurns;
  readonly turn: Turn;
}

/** How many Turns before the window are read for what outlived them, besides a working Subagent's. */
const EARLIER_TURNS = 3;

const endOf = ({ endedAt }: Turn) => (endedAt === null ? Infinity : Date.parse(endedAt));

/** A session's Turns, from the store when those in memory don't go back far enough. */
export const turnsOf = (
  store: Pick<LeftStore, "readTurns">,
  record: SessionTurns,
  window: Window
) =>
  reachesBack(record, window)
    ? store.readTurns({ sessionId: record.session.id, beforeIndex: null, limit: null })
    : Effect.succeed(record.turns);

/** The latest Turns of `record` that ended before `window`, and those whose Subagent still works. */
export const endedBefore = Effect.fnUntraced(function* (
  store: Pick<LeftStore, "readTurns" | "readTurn">,
  record: SessionTurns,
  window: Window
) {
  const { session } = record;
  const turns = yield* turnsOf(store, record, window);
  const before = turns.filter((turn) => endOf(turn) <= window.from);
  const oldest = turns[0];

  const older =
    before.length < EARLIER_TURNS && oldest !== undefined && session.turnCount > turns.length
      ? yield* store.readTurns({
          sessionId: session.id,
          beforeIndex: oldest.index,
          limit: EARLIER_TURNS,
        })
      : [];

  const found = new Map([...older, ...before].slice(-EARLIER_TURNS).map((turn) => [turn.id, turn]));

  for (const { turnId } of record.subagents?.values() ?? []) {
    if (found.has(turnId)) continue;

    const turn =
      turns.find(({ id }) => id === turnId) ??
      (yield* store.readTurn({ sessionId: session.id, turnId }));

    if (turn !== null && endOf(turn) <= window.from) found.set(turnId, turn);
  }

  return [...found.values()].map((turn): TurnOf => ({ record, turn }));
});

/** When its Harness reported each background task's end, which began another Turn. */
const reportedEnds = ({ turns }: SessionTurns): ReadonlyMap<string, number> =>
  new Map(
    turns.flatMap(({ trigger, startedAt }) =>
      harnessTriggered(trigger)
        ? trigger.tasks.map(({ id }) => [id, Date.parse(startedAt)] as const)
        : []
    )
  );

/** A command without what it printed or was seen to change: only that it may run on matters. */
const bare = (item: Running["item"]): Running["item"] =>
  TurnItem.cases.CommandExecution.make({
    ...Struct.omit(item, ["changes", "moreChanges"]),
    output: "",
  });

/** Where an item may have written, and nothing else of it. */
const place = (item: TurnItem): ReadonlyArray<TurnItem> => {
  if (TurnItem.guards.CommandExecution(item)) return [bare(item)];

  if (!TurnItem.guards.FileChange(item)) return [];
  const changes = item.changes.map(({ path, kind }) => ({ path, kind }));

  return [TurnItem.cases.FileChange.make({ ...item, changes })];
};

const leftIn = (
  { record, turn }: TurnOf,
  items: ReadonlyArray<TurnItem>,
  agents: ReadonlyArray<Worklog>
): Left | null => {
  const from = endOf(turn);
  const ends = reportedEnds(record);
  const subagents = agents.filter(({ during }) => during.to > from);

  const all = [...items, ...agents.flatMap((agent) => agent.items)];
  const did = all.flatMap(place);

  const commands = all.flatMap((item) => {
    if (!TurnItem.guards.CommandExecution(item) || !mayRunOn(item)) return [];

    const started =
      item.startedAt == null ? Date.parse(turn.startedAt) : Date.parse(item.startedAt);

    const to = outlastsItsTask(item) ? Infinity : (ends.get(item.backgroundTaskId!) ?? Infinity);

    return to > from ? [{ item: bare(item), during: { from: started, to } }] : [];
  });

  const cutAt = Math.max(
    cutShort(turn) ? from : -Infinity,
    ...agents.flatMap(({ cut, during }) => (cut === true ? [during.to] : []))
  );

  if (subagents.length + did.length === 0 && cutAt === -Infinity) return null;
  const to = Math.max(from, ...[...subagents, ...commands].map(({ during }) => during.to));

  return { record, turn, during: { from, to }, did, subagents, commands, cutAt };
};

const kept = new ReadTurns<Left | null>();

/** What each of these ended Turns did and left at work; nothing for one that did neither. */
export const leftBy = Effect.fnUntraced(function* (
  store: LeftStore,
  asked: ReadonlyArray<TurnOf>,
  upTo: number
) {
  const turnIds = asked.map(({ turn }) => turn.id);

  const last = yield* store.lastItems({ turnIds, upTo });
  const lastOf = ({ turn }: TurnOf) => last.get(turn.id) ?? 0;

  const unread = asked.flatMap((one) =>
    kept.get(one.record, one.turn.id, lastOf(one)) === undefined ? [one.turn.id] : []
  );

  const items = yield* store.readTurnItems({ turnIds: unread, upTo });
  const agents = yield* store.readSubagents({ turnIds: unread, upTo });

  return asked.flatMap((one) => {
    const { record, turn } = one;
    const known = kept.get(record, turn.id, lastOf(one));

    if (known !== undefined) return known ?? [];

    const left = leftIn(
      one,
      items.get(turn.id) ?? [],
      (agents.get(turn.id) ?? []).map((detail) => ({
        items: detail.items,
        during: windowOf(detail.subagent, detail.subagent),
        cut: cutShort(detail.subagent),
      }))
    );

    kept.keep(record, turn.id, lastOf(one), left);

    return left ?? [];
  });
});

/** What was still at work since `from`, its earlier writes left out; null when nothing was. */
export const leftSince = (left: Left, from: number): Left | null => {
  const subagents = left.subagents.flatMap((log) =>
    log.during.to > from ? [workAfter(log, from)] : []
  );

  const commands = left.commands.filter(({ during }) => during.to > from);

  return subagents.length + commands.length === 0 ? null : { ...left, subagents, commands };
};

/** Whether a Turn of a session at work elsewhere, or what it left, is known to write under `root`. */
export const wroteUnder = ({ did }: Left, away: Away, pathOf: PathOf) =>
  did.some((item) => writesUnder(away, pathOf, item));
