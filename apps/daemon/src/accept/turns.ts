/**
 * The Turns an accept works on: the session's Turns from the store, which of
 * them are already committed, and the commits their checkpoints point at.
 */
import {
  AcceptRefused,
  type ChangedBy,
  GitError,
  NotFound,
  type SessionId,
  type Turn,
  type TurnId,
} from "@polaris/protocol";
import { Effect } from "effect";
import { type Attribution, attributeTurns } from "../git/attribution/index.ts";
import { findRepoRoot, GitCommandError, gitText, resolveCommit, resolveHead } from "../git/git.ts";
import { finishingGit, interruptibleGit, interruptibleGitPromise } from "../git/interrupt.ts";
import type { EventStore } from "../store/EventStore.ts";
import type { SessionRecord } from "../store/model.ts";
import { type CheckpointedTurn, CommitRefused, committedTurnIds, rehearse } from "./commit.ts";
import { splitPaths } from "./revert.ts";
import { sharedReason } from "./shared.ts";
import { type UserTurn, userTurnsOf } from "./userTurns.ts";

type Store = EventStore["Service"];

export interface AcceptContext {
  readonly record: SessionRecord;
  readonly root: string;
  readonly turns: ReadonlyArray<Turn>;
  readonly through: Turn;
  /** Not yet committed, through `through`, oldest first. */
  readonly range: ReadonlyArray<Turn>;
  /** `range` by user Turn: what the plan lists and "one commit per turn" commits. */
  readonly userTurns: ReadonlyArray<UserTurn>;
  readonly later: ReadonlyArray<Turn>;
}

/** Git and refusal failures as the RPCs' errors. */
export const acceptFailure = (root: string) => (cause: unknown) => {
  if (cause instanceof CommitRefused) return new AcceptRefused({ reason: cause.message });

  const message =
    cause instanceof GitCommandError
      ? cause.message
      : cause instanceof Error
        ? cause.message
        : String(cause);

  return new GitError({ cwd: root, message });
};

/** Git that writes (commits, branches, pushes): an interrupt lets it finish first. */
export const tryGit = <A>(root: string, run: () => Promise<A>) =>
  finishingGit({ try: run, catch: acceptFailure(root) });

/** Git that only reads: an interrupt kills it. */
export const readGit = <A>(root: string, run: () => Promise<A>) =>
  interruptibleGit({ try: run, catch: acceptFailure(root) });

/** The repository the session works in. */
export const sessionRoot = Effect.fn("accept.root")(function* (store: Store, sessionId: SessionId) {
  const model = yield* store.model;
  const record = model.sessions.get(sessionId);

  if (record === undefined) return yield* new NotFound({ what: "session", id: sessionId });
  const root = yield* interruptibleGitPromise(() => findRepoRoot(record.session.cwd));

  return root === null
    ? yield* new AcceptRefused({ reason: `${record.session.cwd} is not in a git repository` })
    : root;
});

export const loadAccept = Effect.fn("accept.load")(function* (
  store: Store,
  sessionId: SessionId,
  /** Null: through the latest Turn. */
  throughTurnId: TurnId | null
) {
  const model = yield* store.model;
  const record = model.sessions.get(sessionId);

  if (record === undefined) return yield* new NotFound({ what: "session", id: sessionId });

  const turns = yield* store
    .readTurns({ sessionId, beforeIndex: null, limit: null })
    .pipe(Effect.mapError((e) => new GitError({ cwd: record.session.cwd, message: e.message })));

  const through =
    throughTurnId === null ? turns.at(-1) : turns.find((turn) => turn.id === throughTurnId);

  if (through === undefined) {
    return yield* new NotFound({ what: "turn", id: throughTurnId ?? "latest" });
  }

  const root = yield* sessionRoot(store, sessionId);

  const committed = yield* readGit(root, () => committedTurnIds(root, sessionId));

  const lastCommitted = Math.max(
    -1,
    ...turns.filter((t) => committed.has(t.id)).map((t) => t.index)
  );

  const range = turns.filter((t) => t.index > lastCommitted && t.index <= through.index);

  return {
    record,
    root,
    turns,
    through,
    range,
    userTurns: userTurnsOf(range, turns),
    later: turns.filter((t) => t.index > through.index),
  } satisfies AcceptContext;
});

/** Each user Turn's checkpoint commits; refused when one has none (one in flight, or no git then). */
export const checkpointed = (root: string, turns: ReadonlyArray<UserTurn>) =>
  readGit(root, async () => {
    const out: Array<CheckpointedTurn> = [];

    for (const turn of turns) {
      const before = turn.before && (await resolveCommit(root, turn.before));
      const after = turn.after && (await resolveCommit(root, turn.after));

      if (!before || !after) {
        throw new CommitRefused(`Turn ${turn.number} has no checkpoint to commit from`);
      }

      out.push({
        turnIds: turn.turns.map(({ id }) => id),
        number: turn.number,
        before,
        since: turn.since,
        after,
      });
    }

    return out;
  });

/** The first and last Turn of a run of user Turns, and when its change starts. */
const endsOf = (turns: ReadonlyArray<CheckpointedTurn>) => {
  const ids = turns.flatMap(({ turnIds }) => turnIds);

  return { firstTurnId: ids[0]!, lastTurnId: ids.at(-1)!, since: turns[0]?.since ?? null };
};

/** A run of Turns as one change: the session's own part when others worked in the checkout. */
export const wholeChange = Effect.fn("accept.wholeChange")(function* (
  store: Store,
  { record, root }: AcceptContext,
  turns: ReadonlyArray<CheckpointedTurn>
) {
  const [first, last] = [turns[0], turns.at(-1)];

  if (first === undefined || last === undefined) return null;

  const own = yield* attributeTurns(
    store,
    { sessionId: record.session.id, ...endsOf([first, last]) },
    Effect.succeed({ root, before: first.before, after: last.after })
  ).pipe(Effect.mapError(acceptFailure(root)));

  return own === null ? { from: first.before, to: last.after } : { from: own.base, to: own.head };
});

/**
 * `checkpointed`, each Turn with its session's own part when others worked in the checkout
 * meanwhile (ADR 0153). Refused when a file's changes can't be told apart, or its part can't be
 * committed by itself: an accept never commits another session's changes.
 */
export const ownTurns = Effect.fn("accept.ownTurns")(function* (store: Store, ctx: AcceptContext) {
  const { root } = ctx;
  const sessionId = ctx.record.session.id;
  const shared = new Map<string, ReadonlyArray<ChangedBy>>();

  const turns = yield* Effect.forEach(yield* checkpointed(root, ctx.userTurns), (turn) =>
    Effect.gen(function* () {
      const own = yield* attributeTurns(
        store,
        { sessionId, ...endsOf([turn]) },
        Effect.succeed({ root, before: turn.before, after: turn.after })
      ).pipe(Effect.mapError(acceptFailure(root)));

      if (own === null) return turn;

      for (const path of yield* readGit(root, () => uncommitted(root, own)))
        shared.set(path, own.shared.get(path) ?? []);

      return { ...turn, own } satisfies CheckpointedTurn;
    })
  );

  const reason = sharedReason(shared);

  if (reason !== null) return yield* new AcceptRefused({ reason });
  yield* readGit(root, () => rehearse(root, turns));

  return turns;
});

/** The files changed by others too that HEAD doesn't already hold as the Turn left them. */
const uncommitted = async (root: string, { head, shared }: Attribution) => {
  if (shared.size === 0) return [];
  const commit = await resolveHead(root);

  if (commit === null) return [...shared.keys()];

  return splitPaths(
    await gitText(root, [
      "--literal-pathspecs",
      "diff",
      "--name-only",
      "-z",
      "--no-renames",
      commit,
      head,
      "--",
      ...shared.keys(),
    ])
  );
};
