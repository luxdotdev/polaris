/** The shared "open in editor" action for components (`routes/editor.ts`). */
import { PixelFailedIcon, showToast } from "@polaris/ui";
import { createElement, useCallback } from "react";
import { type EditorLocation, openInEditor } from "../../routes/editor.ts";
import { useConnection, useNavigation } from "../../shell/hooks.ts";
import { expandHome } from "../../../shared/hostPath.ts";
import { commandShortcut } from "../../../shared/keymap.ts";
import { hasClientCapability } from "../bridge.ts";

export type OpenInEditor = (location: EditorLocation) => boolean;

const refused = (title: string, message: string) =>
  showToast({
    source: "starlight",
    icon: createElement(PixelFailedIcon, { size: 16 }),
    title,
    message,
  });

/** Opens a file in Edit; a toast says why it can't: no Workspace, or a `~/` path with no known home. */
export const useOpenInEditor = (): OpenInEditor => {
  const { store } = useConnection();
  const navigation = useNavigation();

  return useCallback(
    (location) => {
      if (!hasClientCapability("editor")) return false;

      const app = store.getState();
      const selection = navigation.current();

      const host = app.hosts.find((h) => h.key === location.hostKey);
      const path = expandHome(location.path, host?.status.host?.homeDir ?? null);

      const opened = openInEditor(
        { app, actions: navigation.actions, selected: selection },
        { ...location, path }
      );

      const label = host?.label ?? "this host";

      // The home comes with the connection's `hello`, so a Host not reached yet has none.
      if (!opened && (path === "~" || path.startsWith("~/")))
        refused(
          `Couldn't open ${location.path}`,
          `The home folder on ${label} isn't known until it connects. Try again then.`
        );
      else if (!opened && (app.hostModels[location.hostKey]?.workspaces.size ?? 0) === 0)
        refused(
          `No workspace on ${label}`,
          `Add a workspace on this host (${commandShortcut("workspace.add")}) to edit it.`
        );

      return opened;
    },
    [store, navigation]
  );
};
