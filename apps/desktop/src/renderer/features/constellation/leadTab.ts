/** Which tab a Lead's Output shows, set from outside its view (a notification click). */
import { pickTab } from "../session/output/front/index.ts";
import type { LeadTab } from "./state.ts";

/** Puts a Lead's Output on `tab`, in place of whatever it showed. */
export const showLeadTab = (hostKey: string, sessionId: string, tab: LeadTab) =>
  pickTab(hostKey, sessionId, tab);
