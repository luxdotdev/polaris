/**
 * What an Agent Session's Turns changed when others worked in its checkout meanwhile (ADR 0153):
 * the diff, the commit and the Risk Summary all read it here. The rest loads once there is another.
 */
import type { SessionId, Timestamp, Turn, TurnId } from "@polaris/protocol";
import { Effect } from "effect";
import type { EventStore } from "../../store/EventStore.ts";
import {
  DiffNotFound,
  type DiffOptions,
  type DiffResult,
  diffTrees,
  diffTurns,
  type TurnEnds,
  turnEnds,
} from "../diff.ts";
import { interruptibleGit } from "../interrupt.ts";
import type { Attribution } from "./attribute.ts";
import type * as Reaching from "./reaching.ts";
import { neighbours, sharedDuring, windowOf } from "./neighbours.ts";

export type { Attribution } from "./attribute.ts";

type Store = EventStore["Service"];

export interface TurnRun {
  readonly sessionId: SessionId;
  readonly firstTurnId: TurnId;
  readonly lastTurnId: TurnId;
  /** When its `ends` start, if that is before the first Turn did. */
  readonly since?: Timestamp | null;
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

const everyone = (
  store: Store,
  ...asked: Parameters<typeof Reaching.everyoneDuring> extends [unknown, ...infer Rest]
    ? Rest
    : never
) =>
  Effect.flatMap(
    Effect.promise(() => import("./reaching.ts")),
    ({ everyoneDuring }) => everyoneDuring(store, ...asked)
  );

/** The other sessions that may have worked in the checkout during the Turns; null when none did. */
const othersDuring = Effect.fnUntraced(function* (store: Store, run: TurnRun, teammate: boolean) {
  const model = yield* store.model;
  const viewer = model.sessions.get(run.sessionId);

  // Nothing to attribute with: the owner sees everything, a Teammate nothing.
  const unknown = (what: string, id: string) =>
    teammate ? Effect.fail(new DiffNotFound(what, id)) : Effect.succeed(null);

  if (viewer === undefined) return yield* unknown("session", run.sessionId);
  const first = yield* findTurn(store, viewer.turns, run.sessionId, run.firstTurnId);
  const last = yield* findTurn(store, viewer.turns, run.sessionId, run.lastTurnId);

  if (first === null || last === null) return yield* unknown("turn", run.lastTurnId);
  const startedAt = run.since ?? first.startedAt;
  const window = windowOf({ startedAt, endedAt: first.endedAt }, last);

  const others = teammate
    ? yield* everyone(store, model, viewer, window)
    : {
        store,
        sessions: model.sessions,
        nearby: neighbours(model.sessions, model.worktrees, viewer, window),
      };

  return !sharedDuring(others.sessions, run.sessionId, others.nearby)
    ? null
    : { ...others, viewer, window, upTo: model.sequence, teammate };
});

/**
 * The session's own part of what changed between `ends`; null when it was alone in its checkout,
 * so everything is. `ends` is read only once another session was there. For a `teammate`, files
 * another session also changed are left out too.
 */
export const attributeTurns = Effect.fn("git.attributeTurns")(function* <E, R>(
  store: Store,
  run: TurnRun,
  ends: Effect.Effect<TurnEnds, E, R>,
  teammate = false
) {
  const during = yield* othersDuring(store, run, teammate);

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

export interface AttributedDiffOptions extends DiffOptions {
  /** Read through a Share: refused, never whole, when there is nothing to attribute with. */
  readonly teammate?: boolean;
}

/** The diff of a run of Turns, less what its session didn't change. */
export const attributedDiff = Effect.fn("git.attributedDiff")(function* (
  store: Store,
  cwd: string,
  run: TurnRun,
  options: AttributedDiffOptions = {}
) {
  const own = yield* attributeTurns(
    store,
    run,
    interruptibleGit({ try: () => turnEnds(cwd, run, options), catch: asIs }),
    options.teammate
  );

  const diff = yield* interruptibleGit({
    try: () =>
      own === null ? diffTurns(cwd, run, options) : diffTrees(own.root, own.base, own.head),
    catch: asIs,
  });

  return { diff, own } satisfies TurnsDiff;
});
