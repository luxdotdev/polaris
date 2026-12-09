/**
 * The working directory a Terminal's shell reports (OSC 7, ADR 0143). Output is
 * untrusted, so a report counts only where Shell Integration sends one (V-159).
 */
import { SHELL_PROMPT_OSC } from "@polaris/protocol";
import type { Terminal } from "@xterm/xterm";
import { parsePromptMark } from "../prompt/parse.ts";

const OSC_CWD = 7;

export interface Osc7 {
  readonly host: string;
  readonly path: string;
}

/** OSC 7's `file://host/path`, percent-decoded, as zsh, bash and fish report it. */
export const parseOsc7 = (data: string): Osc7 | null => {
  if (!data.startsWith("file://")) return null;
  const slash = data.indexOf("/", "file://".length);

  if (slash < 0) return null;

  try {
    return {
      host: decodeURIComponent(data.slice("file://".length, slash)),
      path: decodeURIComponent(data.slice(slash)),
    };
  } catch {
    return null;
  }
};

const shortName = (name: string) => name.toLowerCase().split(".", 1)[0] ?? "";

/** Empty, `localhost`, or the Host's own name (with or without its domain). */
export const hostMatches = (host: string, hostName: string | null) =>
  host === "" ||
  host.toLowerCase() === "localhost" ||
  (hostName !== null && hostName !== "" && shortName(host) === shortName(hostName));

export interface CwdTracker {
  /** The shell's directory: its last report, else `openedIn` before any command; null if unknown. */
  readonly current: (openedIn: string) => string | null;
  readonly dispose: () => void;
}

/**
 * Shell Integration reports the cwd between a command's end (133;D), or startup, and
 * the next prompt (133;A/B); the report applies when that prompt starts. Anything else,
 * including a report a program prints before the shell's own 133;D, is ignored.
 */
export const trackCwd = (term: Terminal, hostName: () => string | null): CwdTracker => {
  /** Null before any command, so the Terminal's opening folder. */
  let known: { readonly path: string | null } | null = null;
  let pending: string | null = null;
  let betweenPrompts = true;

  const onReport = (data: string) => {
    const report = parseOsc7(data);

    if (
      betweenPrompts &&
      report !== null &&
      term.buffer.active.type !== "alternate" &&
      hostMatches(report.host, hostName())
    )
      pending = report.path;

    return false;
  };

  const onMark = (data: string) => {
    const mark = parsePromptMark(data);

    if (mark === "commandEnd") {
      betweenPrompts = true;
      pending = null;
    } else if (mark === "commandStart") {
      betweenPrompts = false;
      pending = null;
      known = { path: null };
    } else if (mark !== null) {
      if (betweenPrompts && pending !== null) known = { path: pending };
      betweenPrompts = false;
      pending = null;
    }

    return false;
  };

  const subscriptions = [
    term.parser.registerOscHandler(OSC_CWD, onReport),
    term.parser.registerOscHandler(SHELL_PROMPT_OSC, onMark),
  ];

  return {
    current: (openedIn) => (known === null ? openedIn : known.path),
    dispose: () => {
      for (const subscription of subscriptions) subscription.dispose();
    },
  };
};
