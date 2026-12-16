/**
 * The crash prompt (ADR 0145, ENG-1674): offers Feedback for a crash at most once per Crash
 * Signature per Host per week, never after "Don't ask about crashes". Both persist in one file.
 */
import { join } from "node:path";
import type { CrashSignature } from "@polaris/feedback/crashSignature";
import { Option, Schema } from "effect";
import type { CrashPrompt, CrashPromptProcess } from "../../shared/crashPrompt.ts";
import { readPrivateFile, replacePrivateFile } from "../telemetry/diagnostics/files.ts";

export const CRASH_PROMPTS_FILE = "crash-prompts.json";

export const CRASH_PROMPT_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;

const MAX_BYTES = 64 * 1024;

/** Kept per Host and signature; the oldest go first past this many. */
const MAX_SHOWN = 256;

const PromptState = Schema.Struct({
  optedOut: Schema.Boolean,
  /** `<hostKey> <signature>` → when the prompt was last shown, in ms. */
  shown: Schema.Record(Schema.String, Schema.Number),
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
}

export interface CrashPromptsOptions {
  /** The directory the state file lives in (the app's userData). */
  readonly dir: string;
  readonly now?: () => number;
  /** Whether crash reports are on, for the prompt's line. */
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

/** Drops entries a week old, then the oldest past `MAX_SHOWN`. */
const prune = (shown: PromptState["shown"], now: number): PromptState["shown"] =>
  Object.fromEntries(
    Object.entries(shown)
      .filter(([, at]) => now - at < CRASH_PROMPT_INTERVAL_MS)
      .toSorted(([, a], [, b]) => b - a)
      .slice(0, MAX_SHOWN)
  );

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
    state = next;

    try {
      replacePrivateFile(path, JSON.stringify(next));
    } catch {
      // A full disk may ask again; it never stops the app.
    }
  };

  return {
    offer: (notice) => {
      const current = load();

      if (current.optedOut) return false;
      const at = now();
      const last = current.shown[keyOf(notice)];

      if (last !== undefined && at - last < CRASH_PROMPT_INTERVAL_MS && at >= last) return false;

      save({ ...current, shown: prune({ ...current.shown, [keyOf(notice)]: at }, at) });
      options.show({
        hostLabel: notice.hostLabel,
        process: notice.process,
        signature: notice.signature,
        crashReports: options.crashReports(),
      });

      return true;
    },
    optOut: () => save({ optedOut: true, shown: {} }),
    optedOut: () => load().optedOut,
  };
};
