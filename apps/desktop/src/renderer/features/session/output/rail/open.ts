/** The rail's ways into the panel: Changes for the whole session, at a file or at the top. */
import { revealFile, showTurnDiff, uiKey } from "../../state.ts";
import { pickTab } from "../front/index.ts";
import { setOutputOpen } from "../open.ts";

const showChanges = (hostKey: string, sessionId: string) => {
  pickTab(hostKey, sessionId, "changes");
  showTurnDiff(uiKey(hostKey, sessionId), null);
};

/** Opens Output on the whole session's Changes. */
export const openChanges = (hostKey: string, sessionId: string) => {
  showChanges(hostKey, sessionId);
  setOutputOpen(uiKey(hostKey, sessionId), true);
};

/** Opens Output on the whole session's Changes, scrolled to `path`. */
export const openAtFile = (hostKey: string, sessionId: string, path: string) => {
  showChanges(hostKey, sessionId);
  revealFile(uiKey(hostKey, sessionId), path);
  setOutputOpen(uiKey(hostKey, sessionId), true);
};
