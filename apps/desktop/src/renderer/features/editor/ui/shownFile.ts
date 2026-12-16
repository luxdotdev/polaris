/** The file the Editor pane shows: the active file only while no log or diff tab is on top. */
import { useDiffTabs } from "../diff/data/tabs.ts";
import { useLogTabs } from "../status/logTabs.ts";
import { paneOf, PaneView } from "./paneView.tsx";

/** For actions on "the open file" (⇧⌘S, the tree's shortcut hint), never a file hidden under a log. */
export const useShownFile = (
  hostKey: string,
  workspaceId: string,
  active: string | null
): string | null => {
  const logs = useLogTabs(hostKey, workspaceId);
  const diffs = useDiffTabs(hostKey, workspaceId);

  const view = paneOf({
    log: logs.tabs.find((tab) => tab.id === logs.active),
    diff: diffs.tabs.find((tab) => tab.id === diffs.active),
    file: active,
  });

  return PaneView.$is("File")(view) ? view.path : null;
};
