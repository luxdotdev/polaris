/**
 * One readiness gate for every action on a Polaris Subagent (ADR 0143): its moon, composer,
 * Stop, queue and steer retry. Ready only while its Host is connected and its own feed has
 * caught up in the current epoch; a click checks again, so an action never outlives the epoch.
 */
import type { ConnectionState, SessionId } from "@polaris/protocol";
import type { SessionModel } from "../../../store/sessionModel.ts";
import { type AppState, sessionKey } from "../../../store/store.ts";
import { useConnection } from "../../../shell/hooks.ts";
import { useHostAway, useSession } from "../hooks.ts";
import { polarisFeed } from "../model/polarisCard.ts";
import { feedStill } from "../model/subagents.ts";

/** Said while its own feed catches up, before anything can be sent. */
export const CATCHING_UP = "Catching up on its transcript…";

export interface SubagentGate {
  /** Its Host is connected and its feed current: actions may go. */
  readonly ready: boolean;
  /** Why actions wait (its Host away, or its feed catching up); null when ready. */
  readonly reason: string | null;
  /** At the moment of an action: still ready, in the feed epoch this render saw. */
  readonly still: () => boolean;
}

/** Whether a model and Connection State are current: what the gate is open on. */
export const feedReady = (model: SessionModel, connection: ConnectionState | undefined) =>
  !feedStill(polarisFeed(model, connection));

const connectionOf = (state: AppState, hostKey: string) =>
  [...state.hosts, ...state.sharedHosts].find((h) => h.key === hostKey)?.status.state;

/** Is the gate open now, in `epoch`? Read from the store at the moment of the action. */
export const gateOpen = (state: AppState, hostKey: string, session: SessionId, epoch: number) => {
  const model = state.sessions[sessionKey(hostKey, session)];

  return (
    model !== undefined &&
    (model.feedEpoch ?? 0) === epoch &&
    feedReady(model, connectionOf(state, hostKey))
  );
};

export const useSubagentGate = (hostKey: string, session: SessionId): SubagentGate => {
  const model = useSession(hostKey, session);
  const { state, away } = useHostAway(hostKey);
  const { store } = useConnection();
  const ready = feedReady(model, state);
  const epoch = model.feedEpoch ?? 0;

  return {
    ready,
    reason: ready ? null : (away ?? CATCHING_UP),
    still: () => ready && gateOpen(store.getState(), hostKey, session, epoch),
  };
};
