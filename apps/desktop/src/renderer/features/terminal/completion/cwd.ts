/**
 * The working directory a Terminal's shell reports (OSC 7, ADR 0143). A command can
 * `cd`, so after one the directory is unknown until the shell reports it again.
 */
import { SHELL_PROMPT_OSC } from "@polaris/protocol";
import type { Terminal } from "@xterm/xterm";
import { parsePromptMark } from "../prompt/parse.ts";

const OSC_CWD = 7;

/** OSC 7's `file://host/path`, percent-decoded, as zsh, bash and fish report it. */
export const cwdFromOsc7 = (data: string): string | null => {
  if (!data.startsWith("file://")) return null;
  const slash = data.indexOf("/", "file://".length);

  if (slash < 0) return null;

  try {
    return decodeURIComponent(data.slice(slash));
  } catch {
    return null;
  }
};

export interface CwdTracker {
  /** The shell's directory: its last report, else `openedIn` before any command; null if unknown. */
  readonly current: (openedIn: string) => string | null;
  readonly dispose: () => void;
}

export const trackCwd = (term: Terminal): CwdTracker => {
  let reported: string | null = null;
  let ranSinceReport = false;

  const subscriptions = [
    term.parser.registerOscHandler(OSC_CWD, (data) => {
      const cwd = cwdFromOsc7(data);

      if (cwd !== null) {
        reported = cwd;
        ranSinceReport = false;
      }

      return false;
    }),
    term.parser.registerOscHandler(SHELL_PROMPT_OSC, (data) => {
      if (parsePromptMark(data) === "commandStart") ranSinceReport = true;

      return false;
    }),
  ];

  return {
    current: (openedIn) => (ranSinceReport ? null : (reported ?? openedIn)),
    dispose: () => {
      for (const subscription of subscriptions) subscription.dispose();
    },
  };
};
