/**
 * Fork from here (ENG-546): a new agent session from one of a session's Turns, on its own Harness
 * and Model, opened once the Host has it. One fork per Turn at a time, so a second tap never makes two.
 */
import { Command, type HarnessKind, SessionId, TurnId } from "@polaris/protocol";
import { createActionStore } from "@polaris/view-state";
import { Option } from "effect";
import { newSessionId } from "../newSession/model.ts";

export interface ForkFrom {
  readonly hostId: string;
  readonly sessionId: string;
  readonly turnId: string;
  readonly harness: HarnessKind;
}

/** Null Model and effort keep the parent's (`ForkSession`). */
export const forkTurnCommand = (from: ForkFrom, sessionId: SessionId): Command =>
  Command.cases.ForkSession.make({
    sessionId,
    fromSessionId: SessionId.make(from.sessionId),
    fromTurnId: TurnId.make(from.turnId),
    harness: from.harness,
    model: null,
    effort: null,
  });

const forks = createActionStore<SessionId, string>({ defect: () => "Couldn't fork" });

/**
 * Forks through `dispatch`, which answers why the Host refused or null. Gives the refusal to
 * `onRefused`, or the new session to `open` while the thread it came from is still in front (once
 * left, the fork only joins the list); neither while the same Turn's fork is in flight.
 */
export const forkTurn = async (
  from: ForkFrom,
  dispatch: (command: Command) => Promise<string | null>,
  done: {
    readonly inFront: () => boolean;
    readonly open: (sessionId: SessionId) => void;
    readonly onRefused: (reason: string) => void;
  }
): Promise<void> => {
  const key = JSON.stringify([from.hostId, from.sessionId, from.turnId]);

  const outcome = await forks.run(key, async () => {
    const sessionId = newSessionId();
    const refusal = await dispatch(forkTurnCommand(from, sessionId));

    return refusal === null ? { ok: true, value: sessionId } : { ok: false, error: refusal };
  });

  if (Option.isNone(outcome)) return;
  forks.forget(key);

  if (!outcome.value.ok) done.onRefused(outcome.value.error);
  else if (done.inFront()) done.open(outcome.value.value);
};
