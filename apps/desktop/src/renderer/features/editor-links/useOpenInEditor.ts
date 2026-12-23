/** The shared "open in editor" action for components (`routes/editor.ts`). */
import { PixelFailedIcon, showToast } from "@polaris/ui";
import { createElement, useCallback } from "react";
import { type EditorLocation, openInEditor } from "../../routes/editor.ts";
import { useConnection, useNavigation } from "../../shell/hooks.ts";
import { expandHome } from "../../../shared/hostPath.ts";
import { commandShortcut } from "../../../shared/keymap.ts";
import { hasClientCapability } from "../bridge.ts";

export type OpenInEditor = (location: EditorLocation) => boolean;

/** Opens a file in Edit; a Host without a Workspace says so in a toast. */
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

      if (!opened && (app.hostModels[location.hostKey]?.workspaces.size ?? 0) === 0) {
        const label = host?.label ?? "this host";

        showToast({
          source: "starlight",
          icon: createElement(PixelFailedIcon, { size: 16 }),
          title: `No workspace on ${label}`,
          message: `Add a workspace on this host (${commandShortcut("workspace.add")}) to edit it.`,
        });
      }

      return opened;
    },
    [store, navigation]
  );
};
