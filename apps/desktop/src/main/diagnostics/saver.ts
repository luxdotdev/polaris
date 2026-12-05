/** Export diagnostics' Electron side: the save panel, Finder, and this app's logs directory. */
import { homedir } from "node:os";
import { join } from "node:path";
import { environmentSecrets } from "@polaris/protocol";
import { app, BrowserWindow, dialog, shell } from "electron";
import type { DiagnosticsSaver } from "./index.ts";

export const diagnosticsSaver = (): DiagnosticsSaver => ({
  logsDir: app.getPath("logs"),
  redaction: { home: homedir(), secrets: environmentSecrets(process.env) },
  choosePath: async (defaultName) => {
    const options = { defaultPath: join(app.getPath("downloads"), defaultName) };
    const win = BrowserWindow.getFocusedWindow();

    const saved = await (win === null
      ? dialog.showSaveDialog(options)
      : dialog.showSaveDialog(win, options));

    return saved.canceled ? null : saved.filePath || null;
  },
  reveal: (path) => shell.showItemInFolder(path),
  now: () => new Date(),
});
