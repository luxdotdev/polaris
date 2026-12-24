/**
 * Showing and hiding Output for a session. A showing terminal drawer, or one whose last tab
 * closed there, keeps Output open, so hiding Output tucks the drawer (Edit still shows it).
 */
import { useLayoutEffect } from "react";
import {
  releaseKeptOutput,
  type TerminalPlace,
  terminalHoldsOutput,
  tuckTerminal,
  useTerminalHoldsOutput,
  useTerminalKeepsOutput,
} from "../../terminal/index.ts";
import { showSubagent, showSubagentReport, uiKey } from "../state.ts";
import { isOutputOpen, openForEdit, outputCovers, setOutputOpen, useOutputOpen } from "./open.ts";

export const hideOutput = (place: TerminalPlace, sessionId: string) => {
  setOutputOpen(uiKey(place.hostKey, sessionId), false);
  tuckTerminal(place);
};

/** Opens Output unless the user has chosen for this session (a Lead's Constellation tab). */
export const offerOutput = (hostKey: string, sessionId: string) =>
  openForEdit(uiKey(hostKey, sessionId));

export const showOutput = (place: TerminalPlace, sessionId: string) =>
  setOutputOpen(uiKey(place.hostKey, sessionId), true);

/** Opens Output for a link the user clicked: offered beside Intent, opened where it covers Intent. */
export const openForLink = (place: TerminalPlace, sessionId: string) =>
  outputCovers() ? showOutput(place, sessionId) : offerOutput(place.hostKey, sessionId);

/** Opens Output on a Subagent's tab: its transcript, live, or at its report. */
export const openSubagent = (
  place: TerminalPlace,
  sessionId: string,
  subagentId: string,
  at?: "report"
) => {
  const key = uiKey(place.hostKey, sessionId);

  if (at === "report") showSubagentReport(key, subagentId);
  else showSubagent(key, subagentId);
  showOutput(place, sessionId);
};

export const toggleOutput = (place: TerminalPlace, sessionId: string) => {
  const shown =
    isOutputOpen(uiKey(place.hostKey, sessionId)) ||
    terminalHoldsOutput(place.hostKey, place.workspaceId);

  if (shown) hideOutput(place, sessionId);
  else setOutputOpen(uiKey(place.hostKey, sessionId), true);
};

/** Whether Output shows as a panel (else the rail). */
export const useOutputShown = (place: TerminalPlace, sessionId: string): boolean => {
  const open = useOutputOpen(uiKey(place.hostKey, sessionId));
  const terminal = useTerminalHoldsOutput(place.hostKey, place.workspaceId);
  const kept = useTerminalKeepsOutput(place.hostKey, place.workspaceId);

  // The terminal closed under this session's Output: it stays open here, and only here.
  useLayoutEffect(() => {
    if (!kept) return;
    setOutputOpen(uiKey(place.hostKey, sessionId), true);
    releaseKeptOutput(place.hostKey, place.workspaceId);
  }, [kept, place.hostKey, place.workspaceId, sessionId]);

  return open || terminal;
};
