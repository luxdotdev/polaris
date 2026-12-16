/** The crash prompt in the running app (ADR 0145, ENG-1674): its state file, consent and windows. */
import { app, BrowserWindow } from "electron";
import { type AppEvent, CHANNELS } from "../../shared/api.ts";
import type { RendererCrash } from "../../shared/crash.ts";
import { LOCAL_HOST_KEY } from "../hosts.ts";
import type { Settings } from "../settings.ts";
import { clientConsent, clientTelemetryBuild, clientTelemetryEnv } from "../telemetry/consent.ts";
import { createCrashSignatures, type CrashSignatures } from "./index.ts";
import { createCrashPrompts, type CrashPrompts } from "./prompt.ts";

export interface AppCrashPrompts extends Pick<CrashPrompts, "offer" | "optOut"> {
  /** Wraps the renderer crash sink: a crash with a Crash Signature offers the prompt. */
  readonly recording: (record: (report: RendererCrash) => void) => (report: RendererCrash) => void;
  /** Every Crash Signature offered (this app's and its Daemons'), for Feedback's diagnostics. */
  readonly recentSignatures: CrashSignatures["recent"];
}

export const startCrashPrompts = (settings: () => Settings, dev: boolean): AppCrashPrompts => {
  const prompts = createCrashPrompts({
    dir: app.getPath("userData"),
    crashReports: () =>
      clientConsent(
        settings().productTelemetry,
        clientTelemetryEnv(process.env),
        clientTelemetryBuild(app.getVersion(), app.isPackaged && !dev)
      ).tiers.crashReports,
    show: (prompt) => {
      const event: AppEvent = { kind: "crash-prompt", prompt };

      for (const win of BrowserWindow.getAllWindows()) win.webContents.send(CHANNELS.app, event);
    },
  });

  const signatures = createCrashSignatures(app.getPath("logs"));

  const offer: CrashPrompts["offer"] = (notice) => {
    signatures.add(notice.signature);

    return prompts.offer(notice);
  };

  return {
    ...prompts,
    offer,
    recentSignatures: signatures.recent,
    recording: (record) => (report) => {
      record(report);

      if (report.signature === undefined) return;
      offer({
        hostKey: LOCAL_HOST_KEY,
        hostLabel: "this computer",
        process: "client",
        signature: report.signature,
      });
    },
  };
};
