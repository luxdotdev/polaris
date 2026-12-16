/** The crash prompt in the running app (ADR 0145, ENG-1674): its state file, consent and windows. */
import { app, BrowserWindow } from "electron";
import { Effect } from "effect";
import { type AppEvent, CHANNELS } from "../../shared/api.ts";
import type { RendererCrash } from "../../shared/crash.ts";
import { LOCAL_HOST_KEY } from "../hosts.ts";
import type { Settings } from "../settings.ts";
import { clientConsent, clientTelemetryBuild, clientTelemetryEnv } from "../telemetry/consent.ts";
import { createCrashPrompts, type CrashPrompts } from "./prompt.ts";

export interface AppCrashPrompts extends Pick<CrashPrompts, "offer" | "optOut"> {
  /** Wraps the renderer crash sink: a crash with a Crash Signature offers the prompt. */
  readonly recording: (record: (report: RendererCrash) => void) => (report: RendererCrash) => void;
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

  return {
    ...prompts,
    recording: (record) => (report) => {
      record(report);

      if (report.signature === undefined) return;
      prompts.offer({
        hostKey: LOCAL_HOST_KEY,
        hostLabel: "this computer",
        process: "client",
        signature: report.signature,
      });
    },
  };
};

/** What the `crashPrompt.*` requests read; absent in tests that don't build it. */
export interface CrashPromptsContext {
  readonly crashPrompts?: Pick<CrashPrompts, "optOut">;
}

export const crashPromptHandlers = (ctx: CrashPromptsContext) => ({
  "crashPrompt.optOut": () =>
    Effect.as(
      Effect.sync(() => ctx.crashPrompts?.optOut()),
      null
    ),
});
