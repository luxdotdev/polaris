/**
 * Stop on a working Subagent (ENG-1427; the Desktop App's `subagentStop`): a Polaris Subagent's own
 * session is interrupted; a Harness's is stopped where the Host and Harness can while the Turn goes on.
 */
import { Command, SessionId, SubagentId } from "@polaris/protocol";
import { createActionStore } from "@polaris/view-state";
import { Data, Option } from "effect";
import type { SubagentLine } from "./subagents.ts";

export interface StopTarget {
  readonly hostId: string;
  /** The parent's session. */
  readonly sessionId: string;
  readonly subagentId: string;
  /** A Polaris Subagent's own session; null for a Harness's. */
  readonly child: string | null;
}

export type StopView = Data.TaggedEnum<{
  /** Not working, a Teammate's view, or a Harness that can't stop one. */
  None: Record<never, never>;
  /** The Host is away: no Stop can reach it. */
  Away: Record<never, never>;
  /** The Host hasn't answered yet. */
  Stopping: Record<never, never>;
  Ready: Record<never, never>;
}>;

export const StopView = Data.taggedEnum<StopView>();

export interface StopInput {
  readonly status: SubagentLine["status"];
  readonly polaris: boolean;
  /** `session.stop-subagent` on the Host and `stopsSubagents` from the Harness. */
  readonly harnessStops: boolean;
  readonly teammate: boolean;
  readonly away: boolean;
  readonly pending: boolean;
}

export const stopViewOf = (input: StopInput): StopView => {
  if (input.status !== "working" || input.teammate) return StopView.None();

  if (!input.polaris && !input.harnessStops) return StopView.None();

  if (input.away) return StopView.Away();

  return input.pending ? StopView.Stopping() : StopView.Ready();
};

export const stopCommand = ({ sessionId, subagentId, child }: StopTarget): Command =>
  child === null
    ? Command.cases.StopSubagent.make({
        sessionId: SessionId.make(sessionId),
        subagentId: SubagentId.make(subagentId),
      })
    : Command.cases.Interrupt.make({ sessionId: SessionId.make(child) });

/** As the Desktop App says each refusal. */
export const stopFailure = ({ child }: Pick<StopTarget, "child">): string =>
  child === null ? "Couldn't stop the subagent" : "Couldn't stop";

const stops = createActionStore<null, string>({ defect: () => "Couldn't stop" });

const keyOf = ({ hostId, sessionId, subagentId }: StopTarget) =>
  JSON.stringify([hostId, sessionId, subagentId]);

export const subscribeStops = stops.subscribe;

export const stopPending = (target: StopTarget): boolean =>
  stops.get(keyOf(target)).value === "pending";

/** Sends one Stop per Subagent at a time through `dispatch`, which answers why it was refused, or null. */
export const stopSubagent = async (
  target: StopTarget,
  dispatch: (command: Command) => Promise<string | null>,
  onRefused: (reason: string) => void
): Promise<void> => {
  const key = keyOf(target);

  const outcome = await stops.run(key, async () => {
    const refusal = await dispatch(stopCommand(target));

    return refusal === null ? { ok: true, value: null } : { ok: false, error: refusal };
  });

  if (Option.isNone(outcome)) return;
  stops.forget(key);

  if (!outcome.value.ok) onRefused(outcome.value.error);
};
