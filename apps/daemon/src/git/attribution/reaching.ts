/**
 * The Agent Sessions that started outside a checkout and wrote in it all the same (V-518): their
 * file tools or commands name a path there. Read for a Teammate, who may not see their work.
 */
import type { SessionId } from "@polaris/protocol";
import { Effect } from "effect";
import type { EventStore } from "../../store/EventStore.ts";
import type { ReadModel } from "../../store/model.ts";
import { awayFrom, pathsUnder, writesUnder } from "./evidence.ts";
import {
  checkoutRoot,
  farDuring,
  foldsCase,
  neighbours,
  overlaps,
  reachesBack,
  rootNames,
  type SessionTurns,
  sharedDuring,
  type Window,
} from "./neighbours.ts";

export type ReachStore = Pick<
  EventStore["Service"],
  "readTurns" | "readTurnItems" | "readSubagents" | "turnsNaming"
>;

type Model = Pick<ReadModel, "sessions" | "worktrees" | "sequence">;

/** A session's Turns, from the store when those in memory don't go back far enough. */
export const turnsOf = (
  store: Pick<ReachStore, "readTurns">,
  record: SessionTurns,
  window: Window
) =>
  reachesBack(record, window)
    ? store.readTurns({ sessionId: record.session.id, beforeIndex: null, limit: null })
    : Effect.succeed(record.turns);

/** The sessions started elsewhere with an item that may have written in `viewer`'s checkout. */
export const reaching = Effect.fn("git.reaching")(function* (
  store: ReachStore,
  model: Model,
  viewer: SessionTurns,
  nearby: ReadonlyArray<SessionTurns>,
  window: Window
) {
  const byTurn = new Map(
    (yield* Effect.forEach(farDuring(model.sessions, viewer, nearby, window), (record) =>
      Effect.map(turnsOf(store, record, window), (turns) =>
        turns.filter((turn) => overlaps(turn, window)).map((turn) => [turn.id, record] as const)
      )
    )).flat()
  );

  if (byTurn.size === 0) return [];
  const root = checkoutRoot(viewer.session.cwd);
  const names = rootNames(root, viewer.session.cwd);
  const upTo = model.sequence;

  const turnIds = yield* store.turnsNaming({
    turnIds: [...byTurn.keys()],
    paths: names,
    foldCase: foldsCase(root),
    upTo,
  });

  const items = yield* store.readTurnItems({ turnIds, upTo });
  const subagents = yield* store.readSubagents({ turnIds, upTo });
  const found = new Set<SessionTurns>();

  for (const id of turnIds) {
    const record = byTurn.get(id)!;
    const { cwd } = record.session;
    const pathOf = pathsUnder(root, cwd, []);
    const away = awayFrom(root, names, cwd);

    const did = [
      ...(items.get(id) ?? []),
      ...(subagents.get(id) ?? []).flatMap((one) => one.items),
    ];

    if (did.some((item) => writesUnder(away, pathOf, item))) found.add(record);
  }

  return [...found];
});

/** Whether another session may have worked in `viewer`'s checkout during `window`, wherever it started. */
export const anyoneDuring = Effect.fnUntraced(function* (
  store: ReachStore,
  model: Model,
  viewer: SessionTurns,
  window: Window
) {
  const id: SessionId = viewer.session.id;
  const nearby = neighbours(model.sessions, model.worktrees, viewer, window);

  if (sharedDuring(model.sessions, id, nearby)) return true;

  return sharedDuring(model.sessions, id, yield* reaching(store, model, viewer, nearby, window));
});
