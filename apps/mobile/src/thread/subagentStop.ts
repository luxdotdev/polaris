/**
 * Stop on a working Subagent (ENG-1427; the Desktop App's `subagentStop`): a Polaris Subagent's own
 * session is interrupted; a Harness's is stopped where the Host and Harness can while the Turn goes on.
 */
import { Command, SessionId, type Subagent, SubagentId } from "@polaris/protocol";
import { createActionStore } from "@polaris/view-state";
import { Data, Option } from "effect";
import { useEffect } from "react";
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
  /** Its row may be stale: the thread's feed hasn't caught up since the Host came back. */
  CatchingUp: Record<never, never>;
  /** A Stop is on its way, or the Host took it and the Subagent hasn't ended yet. */
  Stopping: Record<never, never>;
  Ready: Record<never, never>;
}>;

export const StopView = Data.taggedEnum<StopView>();

export interface StopInput {
  readonly status: SubagentLine["status"];
  readonly polaris: boolean;
  /** `mayStopSubagents` of the Host and `stopsSubagents` from the Harness. */
  readonly harnessStops: boolean;
  readonly teammate: boolean;
  readonly away: boolean;
  readonly caughtUp: boolean;
  readonly stopping: boolean;
}

export const stopViewOf = (input: StopInput): StopView => {
  if (input.status !== "working" || input.teammate) return StopView.None();

  if (!input.polaris && !input.harnessStops) return StopView.None();

  if (input.away) return StopView.Away();

  if (!input.caughtUp) return StopView.CatchingUp();

  return input.stopping ? StopView.Stopping() : StopView.Ready();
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

/** The session whose Subagents these are. */
type Parent = Pick<StopTarget, "hostId" | "sessionId">;

const prefixOf = ({ hostId, sessionId }: Parent) => `${JSON.stringify([hostId, sessionId])}/`;

const keyOf = (target: StopTarget) => prefixOf(target) + target.subagentId;

export const subscribeStops = stops.subscribe;

/** On its way to the Host, or taken and waiting for the Subagent to end. */
export const isStopping = (target: StopTarget): boolean => {
  const { value } = stops.get(keyOf(target));

  return value === "pending" || value === "done";
};

/**
 * Sends one Stop per Subagent at a time through `dispatch`, which answers why it was refused, or
 * null. One the Host took stays Stopping until `settleStops`.
 */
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

  if (Option.isNone(outcome) || outcome.value.ok) return;
  stops.forget(key);
  onRefused(outcome.value.error);
};

/** Drops each Stop the Host took whose Subagent isn't among those `working`. */
export const settleStops = (parent: Parent, working: ReadonlySet<string>): void => {
  const prefix = prefixOf(parent);

  stops.forgetSettled((key) => key.startsWith(prefix) && !working.has(key.slice(prefix.length)));
};

const NONE: ReadonlySet<string> = new Set();

/**
 * Settles this thread's Stops as its Subagents end, whichever of the end and the answer comes
 * first. Once the feed catches up on a new connection a Subagent still working can be stopped again.
 */
export const useSettledStops = (
  { hostId, sessionId }: Parent,
  subagents: ReadonlyArray<Pick<Subagent, "id" | "status">>,
  syncedEpoch: number | null
): void => {
  useEffect(() => {
    settleStops({ hostId, sessionId }, NONE);
  }, [hostId, sessionId, syncedEpoch]);

  useEffect(() => {
    const working = new Set<string>(
      subagents.flatMap(({ id, status }) => (status === "working" ? [id] : []))
    );

    const settle = () => settleStops({ hostId, sessionId }, working);

    settle();

    return stops.subscribe(settle);
  }, [hostId, sessionId, subagents]);
};
