/** The directory a Harness's shell call was sent to, read from the call's own input (ADR 0011). */
import { isAbsolute, sep } from "node:path";

/** `given` from a session in `cwd`: not normalized, so a `..` after a link follows the link. */
export const directoryFrom = (cwd: string, given: string): string | null => {
  if (given === "" || given.startsWith("~")) return null;

  return isAbsolute(given) ? given : `${cwd}${sep}${given}`;
};

/** An item's directory fields; the Daemon resolves `cwd` unless it is told that it isn't known. */
export const directoryFields = (sent: string | null, cwd: string) =>
  sent === null ? { cwd, realCwd: null } : { cwd: sent };
