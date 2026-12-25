/**
 * The other Agent Sessions that may have written in a checkout while a Turn ran, read for a Teammate,
 * who may not see their work: those at work in it, those whose ended Turns left something running
 * there, and those that started elsewhere and name a path in it (V-518).
 */
import type { Turn, TurnItem } from "@polaris/protocol";
import { Effect } from "effect";
import { type Away, awayFrom, type PathOf, pathsUnder, writesUnder } from "./evidence.ts";
import {
  checkoutRoot,
  everyoneBy,
  foldsCase,
  neighbours,
  overlaps,
  rootNames,
  type SessionTurns,
  sharedDuring,
  type Window,
} from "./neighbours.ts";
import {
  endedBefore,
  leftBy,
  leftSince,
  type LeftStore,
  ReadTurns,
  type TurnOf,
  turnsOf,
  wroteUnder,
} from "./outliving.ts";
import { type HostSessions, type ReachStore, withRemoved } from "./removed.ts";

export type { ReachStore } from "./removed.ts";

/** How many Turns before the window the owner's diff reads for a Harness Subagent that outlived them. */
const EARLIER_TURNS = 3;

export const earlierTurns = ({ turns }: SessionTurns, window: Window): ReadonlyArray<Turn> =>
  turns
    .filter((turn) => turn.endedAt !== null && Date.parse(turn.endedAt) <= window.from)
    .slice(-EARLIER_TURNS);

/** Of an earlier Turn's items, those known to have started since the window began. */
export const startedSince = (items: ReadonlyArray<TurnItem>, window: Window) =>
  items.filter((item) => item.startedAt != null && Date.parse(item.startedAt) >= window.from);

/** Of these ended Turns, those that left something at work in `window`, or were cut short in it. */
const leftDuring = Effect.fnUntraced(function* (
  store: LeftStore,
  asked: ReadonlyArray<TurnOf>,
  window: Window,
  upTo: number
) {
  const left = yield* leftBy(store, asked, upTo);

  return left.filter((one) => one.cutAt > window.from || leftSince(one, window.from) !== null);
});

const allEndedBefore = (store: LeftStore, records: ReadonlyArray<SessionTurns>, window: Window) =>
  Effect.map(
    Effect.forEach(records, (record) => endedBefore(store, record, window)),
    (turns) => turns.flat()
  );

/** The checkout whose names are looked for, and the Host's sessions as of `upTo`. */
interface Place {
  readonly root: string;
  readonly names: ReadonlyArray<string>;
  readonly upTo: number;
}

const naming = (store: ReachStore, { root, names, upTo }: Place, asked: ReadonlyArray<TurnOf>) =>
  store.turnsNaming({
    turnIds: asked.map(({ turn }) => turn.id),
    paths: names,
    foldCase: foldsCase(root),
    upTo,
  });

const kept = new ReadTurns<boolean>();

/** `naming` for ended Turns, whose answer is kept: any session of the Host has some. */
const endedNaming = Effect.fnUntraced(function* (
  store: ReachStore,
  place: Place,
  asked: ReadonlyArray<TurnOf>
) {
  const turnIds = asked.map(({ turn }) => turn.id);
  const last = yield* store.lastItems({ turnIds, upTo: place.upTo });
  const lastOf = ({ turn }: TurnOf) => last.get(turn.id) ?? 0;
  const keyOf = ({ turn }: TurnOf) => [turn.id, ...place.names].join("\0");
  const known = (one: TurnOf) => kept.get(one.record, keyOf(one), lastOf(one));
  const unread = asked.filter((one) => known(one) === undefined);
  const found = new Set(yield* naming(store, place, unread));

  for (const one of unread) kept.keep(one.record, keyOf(one), lastOf(one), found.has(one.turn.id));

  return asked.filter((one) => known(one) === true);
});

/**
 * The sessions started elsewhere with an item that may have written in the checkout, in a Turn of the
 * window, or in an earlier one while its next write may not be recorded yet.
 */
const reaching = Effect.fn("git.reaching")(function* (
  store: ReachStore,
  place: Place,
  far: ReadonlyArray<SessionTurns>,
  window: Window
) {
  const { root, names, upTo } = place;
  const found = new Set<SessionTurns>();

  const reachOf = ({ session }: SessionTurns): readonly [Away, PathOf] => [
    awayFrom(root, names, session.cwd),
    pathsUnder(root, session.cwd, []),
  ];

  const during = (yield* Effect.forEach(far, (record) =>
    Effect.map(turnsOf(store, record, window), (turns) =>
      turns.filter((turn) => overlaps(turn, window)).map((turn): TurnOf => ({ record, turn }))
    )
  )).flat();

  const turnIds = yield* naming(store, place, during);
  const items = yield* store.readTurnItems({ turnIds, upTo });
  const subagents = yield* store.readSubagents({ turnIds, upTo });

  for (const { record, turn } of during) {
    const did = [
      ...(items.get(turn.id) ?? []),
      ...(subagents.get(turn.id) ?? []).flatMap((one) => one.items),
    ];

    if (did.length === 0 || found.has(record)) continue;
    const [away, pathOf] = reachOf(record);

    if (did.some((item) => writesUnder(away, pathOf, item))) found.add(record);
  }

  const unfound = far.filter((record) => !found.has(record));
  const ended = yield* allEndedBefore(store, unfound, window);
  const named = yield* leftBy(store, yield* endedNaming(store, place, ended), upTo);

  const wrote = new Set(
    named.flatMap((left) => (wroteUnder(left, ...reachOf(left.record)) ? [left.record] : []))
  );

  const theirs = [...during, ...ended].filter(({ record }) => wrote.has(record));
  const over = theirs.filter(({ turn }) => turn.endedAt !== null);

  for (const { record, turn } of theirs) if (turn.endedAt === null) found.add(record);

  for (const { record } of yield* leftDuring(store, over, window, upTo)) found.add(record);

  return [...found];
});

/** The sessions that `neighbours` doesn't find, though they may have written in the checkout. */
const othersBeyond = Effect.fnUntraced(function* (
  store: ReachStore,
  { sessions, worktrees, sequence: upTo }: HostSessions,
  viewer: SessionTurns,
  nearby: ReadonlyArray<SessionTurns>,
  window: Window
) {
  const { near, far } = everyoneBy(sessions, worktrees, viewer, window);
  const idle = near.filter((record) => !nearby.includes(record));
  const asked = yield* allEndedBefore(store, idle, window);
  const left = yield* leftDuring(store, asked, window, upTo);
  const here = [...new Set(left.map(({ record }) => record))];

  if (far.length === 0) return here;
  const root = checkoutRoot(viewer.session.cwd);
  const place = { root, names: rootNames(root, viewer.session.cwd), upTo };

  return [...here, ...(yield* reaching(store, place, far, window))];
});

/**
 * Every other session that may have written in `viewer`'s checkout during `window`, wherever it
 * started, its Workspace removed since or not; and what reads them all.
 */
export const everyoneDuring = Effect.fnUntraced(function* <S extends ReachStore>(
  asked: S,
  model: HostSessions,
  viewer: SessionTurns,
  window: Window
) {
  const { store, host } = yield* withRemoved(asked, model);
  const near = neighbours(host.sessions, host.worktrees, viewer, window);
  const beyond = yield* othersBeyond(store, host, viewer, near, window);

  return { store, sessions: host.sessions, nearby: [...near, ...beyond] };
});

/** Whether another session may have worked in `viewer`'s checkout during `window`, wherever it started. */
export const anyoneDuring = Effect.fnUntraced(function* (
  store: ReachStore,
  model: HostSessions,
  viewer: SessionTurns,
  window: Window
) {
  const nearby = neighbours(model.sessions, model.worktrees, viewer, window);

  if (sharedDuring(model.sessions, viewer.session.id, nearby)) return true;
  const all = yield* everyoneDuring(store, model, viewer, window);

  return sharedDuring(all.sessions, viewer.session.id, all.nearby);
});
