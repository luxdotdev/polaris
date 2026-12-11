/**
 * The working directory a Terminal's shell reports (OSC 7, ADR 0144). Output is
 * untrusted, so a report counts only where Shell Integration sends one (V-159).
 */
import { authenticateShellPayload, SHELL_CWD_OSC, SHELL_PROMPT_OSC } from "@polaris/protocol";
import type { Terminal } from "@xterm/xterm";
import { parsePromptMark } from "../prompt/parse.ts";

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
  /** The shell’s authenticated directory, or null until it reports. */
  readonly current: () => string | null;
  readonly dispose: () => void;
}

/**
 * Shell Integration reports the cwd between a command's end (133;D), or startup, and
 * the next prompt (133;A/B); the report applies when that prompt starts. Anything else,
 * including a report a program prints before the shell's own 133;D, is ignored.
 */
export const trackCwd = (
  term: Terminal,
  hostName: () => string | null,
  nonce: () => string | undefined
): CwdTracker => {
  let known: string | null = null;
  let pending: string | null = null;
  let betweenPrompts = true;

  const onReport = (data: string) => {
    const payload = authenticateShellPayload(data, nonce());
    const report = payload === null ? null : parseOsc7(payload);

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
    const payload = authenticateShellPayload(data, nonce());
    const mark = payload === null ? null : parsePromptMark(payload);

    if (mark === "commandEnd") {
      betweenPrompts = true;
      pending = null;
    } else if (mark === "commandStart") {
      betweenPrompts = false;
      pending = null;
      known = null;
    } else if (mark !== null) {
      if (betweenPrompts && pending !== null) known = pending;
      betweenPrompts = false;
      pending = null;
    }

    return false;
  };

  const subscriptions = [
    term.parser.registerOscHandler(SHELL_CWD_OSC, onReport),
    term.parser.registerOscHandler(SHELL_PROMPT_OSC, onMark),
  ];

  return {
    current: () => known,
    dispose: () => {
      for (const subscription of subscriptions) subscription.dispose();
    },
  };
};
