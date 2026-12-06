/** The Simulator as one of Output's tabs: choosing it, and what an agent opening one does. */
import type { TerminalPlace } from "../../terminal/index.ts";
import { onAgentOpened, pickTab } from "./front/index.ts";

/** The user picks the Simulator tab. */
export const pickSimulator = (hostKey: string, sessionId: string) =>
  pickTab(hostKey, sessionId, "simulator");

/**
 * An agent opened a Simulator in this session: bring it forward unless the user is in another
 * Output tab or closed Output themselves, where the tab and rail row show a dot (as the Browser).
 */
export const onAgentSimulator = (place: TerminalPlace, sessionId: string) =>
  onAgentOpened(place, sessionId, "simulator");
