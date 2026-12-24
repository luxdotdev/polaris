/** The crash prompt over IPC (ADR 0150, ENG-1674): main decides when it shows, the renderer draws it. */
import type { CrashSignature } from "@polaris/feedback/crashSignature";
import type { CrashOrigin } from "@polaris/feedback";
import { Schema } from "effect";

/** Whose crash: a Host's Daemon, or this Desktop App. */
export type CrashPromptProcess = "daemon" | "client";

/** What the toast shows; `crashReports` is whether Product Telemetry's crash reports are on. */
export interface CrashPrompt {
  readonly hostLabel: string;
  readonly process: CrashPromptProcess;
  readonly signature: CrashSignature;
  readonly origin: CrashOrigin;
  readonly crashReports: boolean | undefined;
}

export const CrashPromptRequestInputs = {
  /** "Don't ask about crashes". */
  "crashPrompt.optOut": Schema.Struct({}),
} as const;

export type CrashPromptRequestOutputs = {
  readonly "crashPrompt.optOut": null;
};
