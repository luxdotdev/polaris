/**
 * The fan-out suggestion (ENG-1138): when a Turn hands its work to several Subagents, the
 * composer offers to plan it as a Constellation instead, where each piece is a Task to review.
 */

/** The fewest Subagents in one Turn that count as fanning out. */
export const FAN_OUT = 3;

export interface FanOutTurn {
  readonly id: string;
  readonly subagents: number;
}

export interface FanOutInput {
  /** The session's latest Turn and how many Subagents it started. */
  readonly turn: FanOutTurn | null;
  /** The session already leads a Constellation, or is a worker in one. */
  readonly inConstellation: boolean;
  /** The Host runs Constellations. */
  readonly available: boolean;
  /** The Turn the user closed the suggestion for. */
  readonly dismissedTurn: string | null;
  /** The draft already asks for a Constellation (`/constellation`). */
  readonly planning?: boolean;
}

export interface FanOut {
  readonly turnId: string;
  readonly subagents: number;
}

/** The suggestion to show, or null: once per Turn that fanned out, never inside a Constellation. */
export const fanOut = (input: FanOutInput): FanOut | null => {
  const { turn } = input;

  if (turn === null || !input.available || input.inConstellation || input.planning === true)
    return null;

  if (turn.subagents < FAN_OUT || turn.id === input.dismissedTurn) return null;

  return { turnId: turn.id, subagents: turn.subagents };
};

/** The strip's words: what happened, then what a Constellation would add. */
export const fanOutCopy = (subagents: number) => ({
  title: `${subagents} subagents in this turn`,
  detail: "a constellation makes each a task you review",
  action: "Plan constellation",
});
