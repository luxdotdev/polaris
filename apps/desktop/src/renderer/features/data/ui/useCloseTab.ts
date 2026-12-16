/**
 * ⌘W in Data (`tab.close`): closes the open tab as the tab strip does (staged edits ask first);
 * with none open, the window, as elsewhere.
 */
import { useEffect } from "react";
import { useCommands } from "../../../shell/hooks.ts";
import type { DataSessionKey } from "../model/store.ts";
import { requestCloseTab } from "./table/edits/CloseStaged.tsx";

export const useCloseTab = (at: DataSessionKey, active: string | null) => {
  const commands = useCommands();
  const { hostKey, sessionId } = at;

  useEffect(() => {
    return commands.register({
      "tab.close": {
        run: () => {
          if (active === null) window.close();
          else requestCloseTab({ hostKey, sessionId }, active);
        },
      },
    });
  }, [commands, active, hostKey, sessionId]);
};
