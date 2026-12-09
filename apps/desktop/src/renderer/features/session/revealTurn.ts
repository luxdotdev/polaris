/**
 * A request to bring one Turn of a session into view when its conversation shows (the
 * editor’s Origins card and Settings’ memory lessons can open a Turn). The Transcript takes it.
 */
import type { SessionId, TurnId } from "@polaris/protocol";
import { useEffect } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import type { TurnView } from "../../store/sessionModel.ts";
import { type Row, turnStartRow } from "./model/conversation.ts";
import { groupOf, groupTurns } from "./model/turnGroups.ts";
import type { OlderTurns } from "./older.ts";

export interface TurnRequest {
  readonly hostKey: string;
  readonly sessionId: SessionId;
  readonly turnId: TurnId;
}

export const turnRequests = createStore<{ readonly pending: TurnRequest | null }>(() => ({
  pending: null,
}));

export const requestTurn = (request: TurnRequest) => turnRequests.setState({ pending: request });

/** Settle only this request; an effect from one reveal must not consume a newer one. */
const takeTurn = (request: TurnRequest): boolean => {
  if (turnRequests.getState().pending !== request) return false;
  turnRequests.setState({ pending: null });

  return true;
};

export type TurnRevealFailure = "missing" | "load-failed";

/** Page older Turns until the source opens or the available history runs out. */
export const useRequestedTurn = (
  input: {
    readonly hostKey: string;
    readonly sessionId: SessionId;
    readonly turns: ReadonlyArray<TurnView>;
  },
  rows: ReadonlyArray<Row>,
  older: OlderTurns,
  reveal: (key: string) => void,
  unavailable: (failure: TurnRevealFailure) => void
) => {
  const pending = useStore(turnRequests, (s) => s.pending);
  const { hostKey, sessionId, turns } = input;

  useEffect(() => {
    if (pending?.hostKey !== hostKey || pending.sessionId !== sessionId) return;
    const group = groupOf(groupTurns(turns), pending.turnId);
    const row = group === undefined ? undefined : rows[turnStartRow(rows, group.id)];

    if (row !== undefined) {
      if (takeTurn(pending)) reveal(row.key);
    } else if (older.state === "idle") older.load();
    else if (older.state !== "loading" && takeTurn(pending)) {
      unavailable(older.state === "failed" ? "load-failed" : "missing");
    }
  }, [pending, hostKey, sessionId, turns, rows, older, reveal, unavailable]);
};
