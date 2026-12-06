/** Choosing Output's tab: every pick, and an agent opening a tool, goes through the machine. */
import { clearBrowserDot, markBrowserActivity } from "../../../browser/index.ts";
import { clearSimulatorDot, markSimulatorActivity } from "../../../simulator/index.ts";
import { terminalHoldsOutput, type TerminalPlace } from "../../../terminal/index.ts";
import { patchAsideUi } from "../../aside/state.ts";
import { uiKey } from "../../state.ts";
import { offerOutput } from "../actions.ts";
import { isOutputHeldClosed, isOutputOpen } from "../open.ts";
import type { AgentTool, FrontTab } from "./machine.ts";
import { sendFront } from "./store.ts";

const clearDot = (key: string, tool: AgentTool) =>
  tool === "browser" ? clearBrowserDot(key) : clearSimulatorDot(key);

/** Puts the session's Output on `tab`, in place of whatever it showed. */
export const pickTab = (hostKey: string, sessionId: string, tab: FrontTab) => {
  const key = uiKey(hostKey, sessionId);

  sendFront(key, { type: "pick", tab });

  if (tab === "browser" || tab === "simulator") clearDot(key, tab);

  if (tab === "aside") patchAsideUi(key, { viewing: null });
};

/** An agent opened the Browser or a Simulator: show it, or leave a dot (the machine decides). */
export const onAgentOpened = (place: TerminalPlace, sessionId: string, tool: AgentTool) => {
  const key = uiKey(place.hostKey, sessionId);

  const effects = sendFront(key, {
    type: "agent.opened",
    tool,
    panelOpen: isOutputOpen(key) || terminalHoldsOutput(place.hostKey, place.workspaceId),
    heldClosed: isOutputHeldClosed(key),
  });

  if (effects.dot === "browser") markBrowserActivity(key);

  if (effects.dot === "simulator") markSimulatorActivity(key);

  if (!effects.offer) return;
  offerOutput(place.hostKey, sessionId);
  clearDot(key, tool);
};
