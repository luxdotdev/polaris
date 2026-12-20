/** Settings' commands (`shared/keymapSettings.ts`): "Settings…" (⌘,) and one per section, for the K menu. */
import type { CommandHandlers } from "../../routes/commands.ts";
import { checkForUpdates, restartToUpdate, updatesStore } from "./updates/store.ts";
import type { ShellActions } from "../../routes/navigation.ts";
import type { SettingsSection } from "../../routes/selection.ts";
import { hasClientCapability } from "../bridge.ts";
import { sectionEnabled } from "../mission-control/places/index.ts";

const open = (shell: ShellActions, section: SettingsSection) => ({
  run: () => shell.openSettings(section),
  enabled: () => sectionEnabled(section),
});

const updates = () => hasClientCapability("updates");

export const settingsCommands = (shell: ShellActions): CommandHandlers => ({
  "settings.about": open(shell, "about"),
  "updates.check": {
    run: () => {
      shell.openSettings("about");
      void checkForUpdates();
    },
    enabled: updates,
  },
  "updates.restart": {
    run: () => void restartToUpdate(),
    enabled: () => updates() && updatesStore.getState().view?.readyVersion != null,
  },
  "settings.keyboard": open(shell, "keyboard"),
  "settings.open": { run: () => shell.openSettings() },
  "settings.appearance": open(shell, "appearance"),
  "settings.sessions": open(shell, "sessions"),
  "settings.editor": open(shell, "editor"),
  "settings.harnesses": open(shell, "harnesses"),
  "settings.constellations": open(shell, "constellations"),
  "settings.usage": open(shell, "usage"),
  "settings.hosts": open(shell, "hosts"),
  "settings.reviewer": open(shell, "reviewer"),
  "settings.github": open(shell, "github"),
  "settings.account": open(shell, "account"),
  "settings.voice": open(shell, "voice"),
  "settings.attachments": open(shell, "attachments"),
  "github.addAccount": {
    run: () => shell.openSettings("github", { adding: true }),
    enabled: () => sectionEnabled("github"),
  },
});
