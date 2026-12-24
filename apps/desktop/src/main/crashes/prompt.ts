/**
 * The crash prompt (ADR 0150, ENG-1674): offers Feedback for a crash at most once per Crash
 * Signature per Host per week, never after "Don't ask about crashes". Both persist in one file.
 */
import { join } from "node:path";
import type { CrashOrigin } from "@polaris/feedback";
import type { CrashSignature } from "@polaris/feedback/crashSignature";
import type { TelemetryStatus } from "@polaris/protocol";
import { Option, Schema } from "effect";
import type { RendererCrash } from "../../shared/crash.ts";
import type { CrashPrompt, CrashPromptProcess } from "../../shared/crashPrompt.ts";
import { readPrivateFile, replacePrivateFile } from "../telemetry/diagnostics/files.ts";

export const CRASH_PROMPTS_FILE = "crash-prompts.json";

export const CRASH_PROMPT_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;

const MAX_BYTES = 64 * 1024;

/** Daemon prompts per Host per week, whatever signatures it reports (ENG-1698). */
const MAX_PER_HOST = 3;

/** The app's own crashes have their own entries and bytes, so no Host can crowd them out. */
const MAX_APP_SHOWN = 64;

const APP_RESERVED_BYTES = 8 * 1024;

const Shown = Schema.Record(Schema.String, Schema.Number);

const PromptState = Schema.Struct({
  optedOut: Schema.Boolean,
  /** Daemon crashes: `<hostKey> <signature>` → when the prompt was last shown, in ms. */
  shown: Shown,
  /** The Desktop App's own crashes: signature → the same. */
  app: Schema.optional(Shown),
});

type PromptState = typeof PromptState.Type;

const decodeState = Schema.decodeUnknownOption(Schema.fromJsonString(PromptState));

const EMPTY: PromptState = { optedOut: false, shown: {} };

/** A crash seen on a Host, with its Crash Signature. */
export interface CrashNotice {
  readonly hostKey: string;
  readonly hostLabel: string;
  readonly process: CrashPromptProcess;
  readonly signature: CrashSignature;
  readonly origin: CrashOrigin;
  readonly telemetry?:
    | {
        readonly state: TelemetryStatus["state"];
        readonly tiers: { readonly crashReports: boolean };
      }
    | undefined;
}

export interface CrashPromptsOptions {
  /** The directory the state file lives in (the app's userData). */
  readonly dir: string;
  readonly now?: () => number;
  /** The Desktop App’s own effective setting, never a Daemon’s. */
  readonly crashReports: () => boolean;
  readonly show: (prompt: CrashPrompt) => void;
}

export interface CrashPrompts {
  /** Shows the prompt unless opted out or shown for this Host and signature within a week. */
  readonly offer: (notice: CrashNotice) => boolean;
  readonly optOut: () => void;
  readonly optedOut: () => boolean;
}

const keyOf = (notice: CrashNotice) => `${notice.hostKey} ${notice.signature}`;

export const sendsCrashReports = (status: NonNullable<CrashNotice["telemetry"]>) =>
  status.state === "sending" && status.tiers.crashReports;

export const offerRendererCrash = (
  prompts: CrashPrompts,
  hostKey: string,
  report: RendererCrash
) => {
  if (report.signature === undefined) return;
  prompts.offer({
    hostKey,
    hostLabel: "this computer",
    process: "client",
    signature: report.signature,
    origin: "this-computer",
  });
};

const liveOf = (shown: PromptState["shown"], now: number) =>
  Object.entries(shown).filter(([, at]) => now - at < CRASH_PROMPT_INTERVAL_MS);

const admitApp = (shown: PromptState["shown"], signature: string, now: number) => {
  const live = liveOf(shown, now);

  if (live.length >= MAX_APP_SHOWN || live.some(([entry]) => entry === signature)) return;

  return Object.fromEntries([...live, [signature, now]]);
};

const admitDaemon = (shown: PromptState["shown"], notice: CrashNotice, now: number) => {
  const live = liveOf(shown, now);
  const key = keyOf(notice);

  if (live.some(([entry]) => entry === key)) return;

  const ofHost = live.filter(
    ([entry]) => entry.slice(0, entry.lastIndexOf(" ")) === notice.hostKey
  );

  if (ofHost.length >= MAX_PER_HOST) return;

  const next = Object.fromEntries([...live, [key, now]]);

  return Buffer.byteLength(JSON.stringify(next)) > MAX_BYTES - APP_RESERVED_BYTES
    ? undefined
    : next;
};

/** The state with this prompt recorded; undefined when it mustn't show. */
const admit = (state: PromptState, notice: CrashNotice, now: number): PromptState | undefined => {
  if (notice.process === "client") {
    const app = admitApp(state.app ?? {}, notice.signature, now);

    return app && { ...state, app };
  }

  const shown = admitDaemon(state.shown, notice, now);

  return shown && { ...state, shown };
};

export const createCrashPrompts = (options: CrashPromptsOptions): CrashPrompts => {
  const path = join(options.dir, CRASH_PROMPTS_FILE);
  const now = options.now ?? Date.now;

  let state: PromptState | undefined;

  const load = (): PromptState => {
    if (state !== undefined) return state;
    const raw = readPrivateFile(path, MAX_BYTES);

    state = raw === undefined ? EMPTY : Option.getOrElse(decodeState(raw), () => EMPTY);

    return state;
  };

  const save = (next: PromptState) => {
    const raw = JSON.stringify(next);

    if (Buffer.byteLength(raw) > MAX_BYTES) return false;
    state = next;

    try {
      replacePrivateFile(path, raw);
    } catch {
      // A full disk may ask again; it never stops the app.
    }

    return true;
  };

  return {
    offer: (notice) => {
      const current = load();

      if (current.optedOut) return false;
      const next = admit(current, notice, now());

      if (!next || !save(next)) return false;
      options.show({
        hostLabel: notice.hostLabel,
        process: notice.process,
        signature: notice.signature,
        origin: notice.origin,
        crashReports:
          notice.process === "client"
            ? options.crashReports()
            : notice.telemetry && sendsCrashReports(notice.telemetry),
      });

      return true;
    },
    optOut: () => save({ optedOut: true, shown: {} }),
    optedOut: () => load().optedOut,
  };
};
