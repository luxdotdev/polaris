/**
 * Export diagnostics over IPC (Settings → Hosts, ENG-1133): main asks the Host's Daemon for its
 * redacted logs and Turns, adds this app's crash log, and saves one zip where the user picks.
 */
import { Schema } from "effect";

const OnHost = Schema.Struct({ hostKey: Schema.String.check(Schema.isMinLength(1)) });

export const DiagnosticsRequestInputs = {
  "diagnostics.export": OnHost,
} as const;

/** Where the zip went and what it holds; null when the user cancelled the save. */
export interface DiagnosticsExport {
  readonly path: string;
  readonly fileName: string;
  readonly files: ReadonlyArray<string>;
  readonly turns: number;
}

export type DiagnosticsRequestOutputs = {
  readonly "diagnostics.export": DiagnosticsExport | null;
};
