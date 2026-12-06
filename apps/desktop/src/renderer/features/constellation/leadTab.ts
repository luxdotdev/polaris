/** Which tab a Lead's Output shows, set from outside its view (a notification click). */
import { setDataOutputShown } from "../data/output/state.ts";
import { setAsideShown } from "../session/aside/state.ts";
import { leaveBrowser } from "../session/output/browser.ts";
import { leaveSimulator } from "../session/output/simulator.ts";
import { showSubagent, uiKey } from "../session/state.ts";
import { setTracesOutputShown } from "../traces/output/state.ts";
import { type LeadTab, leadKey, patchLeadUi } from "./state.ts";

/** Puts a Lead's Output on `tab`, closing whichever other tab was over it. */
export const showLeadTab = (hostKey: string, sessionId: string, tab: LeadTab) => {
  const key = uiKey(hostKey, sessionId);

  showSubagent(key, null);
  leaveBrowser(hostKey, sessionId);
  leaveSimulator(hostKey, sessionId);
  setDataOutputShown(key, false);
  setTracesOutputShown(key, false);
  setAsideShown(key, false);
  patchLeadUi(leadKey(hostKey, sessionId), () => ({ tab }));
};
