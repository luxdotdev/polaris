/**
 * Picking a Model for a running session (DESIGN.md Harness picker): `SetModel` between Turns,
 * else a Fork. `dispatch` refuses a Model the account can't run (`harness/sendGate.ts`).
 */
import { Commands, newSessionId } from "../../../commands.ts";
import type { SessionData } from "../../../store/plain.ts";
import type { SessionModel } from "../../../store/sessionModel.ts";
import { fastToggle } from "../../harness/model/fast.ts";
import {
  type HarnessOption,
  type ModelChange,
  modelChange,
  type ModelChoice,
  useHarnessModels,
  useModelGate,
  useSignIn,
} from "../../harness/index.ts";
import type { SessionId } from "@polaris/protocol";
import { send } from "../dispatch.ts";
import { canFork, hasCapability, useHost } from "../hooks.ts";
import { forkCommand } from "../model/intent.ts";

export interface ModelChangeInput {
  readonly hostKey: string;
  readonly session: SessionData;
  readonly model: SessionModel;
  readonly onOpenSession?: ((sessionId: SessionId) => void) | undefined;
}

const CHANGE_NOTES: Readonly<Record<ModelChange["kind"], string | undefined>> = {
  fork: "This harness can't switch model in a session; picking one forks a new session",
  set: "Applies from the next turn",
  blocked: undefined,
};

/** Picking a Model: `SetModel` between Turns, else a Fork on it; another Harness forks too. */
export const useModelChange = ({ hostKey, session, model, onOpenSession }: ModelChangeInput) => {
  const host = useHost(hostKey);
  const { switchesModel } = useHarnessModels(hostKey, session.harness);
  const lastDone = model.turns.findLast((t) => t.turn.status !== "working")?.turn;
  const signIn = useSignIn(hostKey);
  const access = useModelGate(hostKey, session.harness);

  const change = modelChange({
    switchesModel,
    canSetModel: hasCapability(host, "session.set-model"),
    canFork: canFork(host),
    turnInFlight: model.turns.at(-1)?.turn.status === "working",
    hasFinishedTurn: lastDone !== undefined,
    archived: session.state === "archived",
  });

  const fork = (harness: string, choice: ModelChoice | null) => {
    if (lastDone === undefined) return;
    const sessionId = newSessionId();

    const command = forkCommand({
      sessionId,
      fromSessionId: session.id,
      fromTurnId: lastDone.id,
      harness,
      model: choice?.model ?? null,
      effort: choice?.effort ?? null,
      serviceTier: choice?.serviceTier ?? null,
      daybreak: choice?.daybreak,
    });

    void send(hostKey, command, "Couldn't fork").then((ok) => {
      if (ok) onOpenSession?.(sessionId);
    });
  };

  const onModel = (choice: ModelChoice) => {
    if (change.kind === "set")
      void send(
        hostKey,
        Commands.SetModel({ sessionId: session.id, ...choice }),
        "Couldn't switch"
      );
    else if (change.kind === "fork") fork(session.harness, choice);
  };

  const blocked = change.kind === "blocked" ? change.reason : undefined;

  const onPick = (option: HarnessOption) =>
    option.status === "needs-sign-in" ? signIn.begin(option) : fork(option.kind, null);

  const note = CHANGE_NOTES[change.kind];

  return {
    onModel,
    note,
    blocked,
    /** `/fast`, or nothing when the tier can't change now or the session's Model is refused. */
    fast: (available: boolean) =>
      fastToggle(
        available,
        blocked ?? access.refusal(session.model, session.daybreak === true) ?? undefined,
        session,
        onModel
      ),
    harnesses:
      lastDone !== undefined && canFork(host)
        ? {
            onPick,
            verb: (o: HarnessOption) =>
              o.status === "needs-sign-in" ? `Sign in to ${o.name}` : `Fork on ${o.name}`,
          }
        : undefined,
    dialog: signIn.dialog,
  };
};
