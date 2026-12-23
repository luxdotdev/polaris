/**
 * What an Agent Session's Turns changed when others worked in its checkout meanwhile (ADR 0153):
 * the diff, the commit and the Risk Summary all read it here. The rest loads once there is another.
 */
import type { SessionId, Turn, TurnId } from "@polaris/protocol";
import { Effect } from "effect";
import type { EventStore } from "../../store/EventStore.ts";
import {
  type DiffOptions,
  type DiffResult,
  diffTrees,
  diffTurns,
  type TurnEnds,
  turnEnds,
} from "../diff.ts";
import { interruptibleGit } from "../interrupt.ts";
import type { Attribution } from "./attribute.ts";
import { neighbours, ownerOf, windowOf } from "./neighbours.ts";

export type { Attribution } from "./attribute.ts";

type Store = EventStore["Service"];

export interface TurnRun {
  readonly sessionId: SessionId;
  readonly firstTurnId: TurnId;
  readonly lastTurnId: TurnId;
}

const findTurn = (
  store: Store,
  turns: ReadonlyArray<Turn>,
  sessionId: SessionId,
  turnId: TurnId
) => {
  const recent = turns.find((turn) => turn.id === turnId);

  return recent === undefined ? store.readTurn({ sessionId, turnId }) : Effect.succeed(recent);
};

/** The other sessions that may have worked in the checkout during the Turns; null when none did. */
const othersDuring = Effect.fnUntraced(function* (store: Store, run: TurnRun) {
  const model = yield* store.model;
  const viewer = model.sessions.get(run.sessionId);

  if (viewer === undefined) return null;
  const first = yield* findTurn(store, viewer.turns, run.sessionId, run.firstTurnId);
  const last = yield* findTurn(store, viewer.turns, run.sessionId, run.lastTurnId);

  if (first === null || last === null) return null;
  const window = windowOf(first, last);
  const nearby = neighbours(model.sessions, model.worktrees, viewer, window);

  const alone = nearby.every(
    (record) => ownerOf(model.sessions, record, run.sessionId) === run.sessionId
  );

  return alone
    ? null
    : { store, sessions: model.sessions, viewer, nearby, window, upTo: model.sequence };
});

/**
 * The session's own part of what changed between `ends`; null when it was alone in its checkout,
 * so everything is. `ends` is read only once another session was there.
 */
export const attributeTurns = Effect.fn("git.attributeTurns")(function* <E, R>(
  store: Store,
  run: TurnRun,
  ends: Effect.Effect<TurnEnds, E, R>
) {
  const during = yield* othersDuring(store, run);

  if (during === null) return null;
  const { attribute } = yield* Effect.promise(() => import("./attribute.ts"));

  return yield* attribute({ ...during, ...(yield* ends) });
});

export interface TurnsDiff {
  readonly diff: DiffResult;
  /** Null when the session was alone: `diff` is everything that changed. */
  readonly own: Attribution | null;
}

const asIs = (cause: unknown) => cause;

/** The diff of a run of Turns, less what its session didn't change. */
export const attributedDiff = Effect.fn("git.attributedDiff")(function* (
  store: Store,
  cwd: string,
  run: TurnRun,
  options: DiffOptions = {}
) {
  const own = yield* attributeTurns(
    store,
    run,
    interruptibleGit({ try: () => turnEnds(cwd, run, options), catch: asIs })
  );

  const diff = yield* interruptibleGit({
    try: () =>
      own === null ? diffTurns(cwd, run, options) : diffTrees(own.root, own.base, own.head),
    catch: asIs,
  });

  return { diff, own } satisfies TurnsDiff;
});
