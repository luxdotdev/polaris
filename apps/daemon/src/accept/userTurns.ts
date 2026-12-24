/**
 * An accept counts in user Turns (`Turn.userTurnNumber`): a Turn the Harness started by itself
 * continues the user Turn before it, and is committed with it.
 */
import { harnessTriggered, type Turn } from "@polaris/protocol";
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
}

/** A Turn the Harness started has no before-checkpoint: it goes on from the Turn before it. */
const startOf = (turn: Turn, all: ReadonlyArray<Turn>) =>
  turn.checkpointBefore === null && harnessTriggered(turn.trigger)
    ? (all.find(({ index }) => index === turn.index - 1)?.checkpointAfter ?? null)
    : turn.checkpointBefore;

/** `range` (oldest first) by user Turn; `all` holds the session's Turns. */
export const userTurnsOf = (
  range: ReadonlyArray<Turn>,
  all: ReadonlyArray<Turn>
): ReadonlyArray<UserTurn> =>
  [...Map.groupBy(range, userTurnNumber)].map(([number, turns]) => ({
    number,
    prompt: all.find((turn) => userTurnNumber(turn) === number)?.prompt ?? "",
    turns,
    before: startOf(turns[0]!, all),
    after: turns.at(-1)!.checkpointAfter,
  }));
