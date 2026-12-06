/** The tab a session's Output shows now. */
import { type FrontAvailable, shownTab, type ShownTab } from "./machine.ts";
import { useFrontSnapshot } from "./store.ts";

/** The picked tab, or the session's first tab while the picked one can't show. */
export const useShownTab = (key: string, can: FrontAvailable): ShownTab =>
  shownTab(useFrontSnapshot(key).value, can);
