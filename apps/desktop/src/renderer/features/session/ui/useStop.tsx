/**
 * The composer's Stop (ENG-1132): one press shows Stopping… until the Turn ends, a refused one
 * gives Stop back, and a Turn that didn't stop offers Force stop.
 */
import type { SessionId } from "@polaris/protocol";
import { type Harness, harnessHue } from "@polaris/ui";
import { type ReactNode, useState } from "react";
import type { TurnView } from "../../../store/sessionModel.ts";
import { send } from "../dispatch.ts";
import { interruptCommand } from "../model/intent.ts";
import { forceStopCommand, type StopPress, stopPhase } from "../model/stopping.ts";
import { RotatingVerb, type useWorkingVerbs } from "../verbs/index.ts";
import type { NoticeStripProps } from "./NoticeStrip.tsx";

type Working = NonNullable<NoticeStripProps["working"]>;

export const useStop = (hostKey: string, sessionId: SessionId, view: TurnView | undefined) => {
  const [pressed, setPressed] = useState<StopPress | null>(null);
  const phase = stopPhase(view, pressed);

  const press = (force: boolean) => {
    const turn = view?.turn;

    const command = force
      ? forceStopCommand(sessionId)
      : interruptCommand(sessionId, turn?.status ?? null);

    if (command === null || turn === undefined) return;
    setPressed({ turn, force });
    void send(hostKey, command, "Couldn't stop").then((ok) => {
      if (!ok) setPressed(null);
    });
  };

  return {
    phase,
    /** Stop and esc: only while nothing has asked yet. */
    stop: () => {
      if (phase === "running") press(false);
    },
    forceStop: () => press(true),
  };
};

/** The Working strip for each phase: the rotating verb and Stop, Stopping…, or didn't stop. */
export const workingStrip = (input: {
  readonly stop: ReturnType<typeof useStop>;
  readonly harness: Harness;
  readonly verbs: ReturnType<typeof useWorkingVerbs>;
  readonly elapsed: ReactNode;
  readonly running: ReactNode;
}): Working => {
  const { stop, elapsed, running } = input;
  const name = harnessHue(input.harness).name;

  switch (stop.phase) {
    case "stopping":
      return { elapsed, label: "Stopping…", status: "stopping", detail: running };
    case "unconfirmed":
      return {
        elapsed,
        label: `${name} didn't stop`,
        status: "unconfirmed",
        detail: "force stop restarts it and interrupts its other sessions",
        onForceStop: stop.forceStop,
      };
    default:
      return {
        elapsed,
        label: <RotatingVerb verbs={input.verbs} spoken={`${name} is working`} />,
        detail: running,
        onStop: stop.stop,
      };
  }
};
