/**
 * An accept counts in user Turns (`Turn.userTurnNumber`): a continuation is committed with
 * the user Turn before it, even if Polaris took a separate checkpoint.
 */
import { harnessTriggered, type Timestamp, type Turn } from "@polaris/protocol";
import { userTurnNumber } from "../store/userTurns.ts";

export interface UserTurn {
  readonly number: number;
  /** What the user asked, even when that Turn itself is committed already. */
  readonly prompt: string;
  /** Its Turns in the range, oldest first; never empty. */
  readonly turns: ReadonlyArray<Turn>;
  /** The checkpoints its change goes between, as Review shows it; null when there is none. */
  readonly before: string | null;
  readonly after: string | null;
  /** When `before` was taken, if by the Turn before: others may have worked since. */
  readonly since: Timestamp | null;
}

/** A Turn the Harness started has no before-checkpoint: it goes on from the Turn before it. */
const startOf = (turn: Turn, all: ReadonlyArray<Turn>): Pick<UserTurn, "before" | "since"> => {
  if (turn.checkpointBefore !== null || !harnessTriggered(turn.trigger))
    return { before: turn.checkpointBefore, since: null };

  const previous = all.find(({ index }) => index === turn.index - 1);

  // Without the time it ended, nobody can say whose the changes since are.
  return previous?.endedAt == null
    ? { before: null, since: null }
    : { before: previous.checkpointAfter, since: previous.endedAt };
};

/** `range` (oldest first) by user Turn; `all` holds the session's Turns. */
export const userTurnsOf = (
  range: ReadonlyArray<Turn>,
  all: ReadonlyArray<Turn>
): ReadonlyArray<UserTurn> =>
  [...Map.groupBy(range, userTurnNumber)].map(([number, turns]) => ({
    number,
    prompt: all.find((turn) => userTurnNumber(turn) === number)?.prompt ?? "",
    turns,
    ...startOf(turns[0]!, all),
    after: turns.at(-1)!.checkpointAfter,
  }));
