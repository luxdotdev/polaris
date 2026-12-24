/**
 * Stop's progress on the Turn in flight (ENG-1132): asked, or past its grace and still running.
 * The Daemon records the ask (`InterruptRequested`); a press shows it before the event lands.
 */
import type { SessionId, Turn, TurnId } from "@polaris/protocol";
import { Commands } from "../../../commands.ts";
import { type TurnView, turnInterrupt } from "../../../store/sessionModel.ts";

export type StopPhase =
  /** Working, and nobody asked it to stop. */
  | "running"
  /** Stop was pressed or recorded; the Harness hasn't ended the Turn yet. */
  | "stopping"
  /** The grace ran out and the Harness's server may still be running it: "didn't stop". */
  | "unconfirmed";

/**
 * What this window pressed, on the Turn as it was then. Ending or Continue replaces the Turn,
 * so a press never outlives the run it stopped.
 */
export interface StopPress {
  readonly turn: Turn;
  readonly force: boolean;
}

/** The phase of `view`'s Turn; null when it isn't working. */
export const stopPhase = (
  view: TurnView | undefined,
  pressed: StopPress | null
): StopPhase | null => {
  if (view?.turn.status !== "working") return null;
  const press = pressed?.turn === view.turn ? pressed : null;
  const { requestedAt, unconfirmedAt } = turnInterrupt(view);

  if (press?.force === true) return "stopping";

  if (unconfirmedAt !== null) return "unconfirmed";

  return requestedAt !== null || press !== null ? "stopping" : "running";
};

/** Stop for a Turn that didn't stop: restarts its Harness server, interrupting the others on it. */
export const forceStopCommand = (sessionId: SessionId, turnId: TurnId) =>
  Commands.Interrupt({ sessionId, turnId, force: true });
