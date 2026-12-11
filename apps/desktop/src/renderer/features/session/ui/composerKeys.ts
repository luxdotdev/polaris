/**
 * What esc does in the session composer (finding 11-2): it stops the Turn only while the
 * working strip offers Stop, so a key never does what no control on screen shows.
 */
import type { SessionState, TurnStatus } from "@polaris/protocol";
import { Data } from "effect";

export type ComposerEscape = Data.TaggedEnum<{
  /** The Turn works and the session says so: the strip shows Stop, and esc is Stop. */
  Stop: Record<never, never>;
  /** Anything else: esc leaves shell mode, if it's on. */
  LeaveShell: Record<never, never>;
}>;

export const ComposerEscape = Data.taggedEnum<ComposerEscape>();

export interface EscapeInput {
  /** The latest loaded Turn's status; null before the first. */
  readonly lastTurn: TurnStatus | null;
  readonly state: SessionState;
}

/** One decider for the working strip, its Stop and esc. */
export const escapeOf = (input: EscapeInput): ComposerEscape =>
  input.lastTurn === "working" && input.state === "working"
    ? ComposerEscape.Stop()
    : ComposerEscape.LeaveShell();
