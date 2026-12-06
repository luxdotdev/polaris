/** The Browser as one of Output's tabs: choosing it, and what an agent's new tab does. */
import type { TerminalPlace } from "../../terminal/index.ts";
import { onAgentOpened, pickTab } from "./front/index.ts";

/** The user picks the Browser tab. */
export const pickBrowser = (hostKey: string, sessionId: string) =>
  pickTab(hostKey, sessionId, "browser");

/**
 * An agent opened a tab in this session's Browser: bring it forward unless the user is in another
 * Output tab, where the Browser tab shows an activity dot.
 */
export const onAgentTab = (place: TerminalPlace, sessionId: string) =>
  onAgentOpened(place, sessionId, "browser");
