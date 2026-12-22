/**
 * The Loop tests' commands and process probes on each Host: a Loop's command runs under
 * `/bin/sh`, and under `cmd.exe` on Windows, which has no hold and no process groups yet.
 */
import { posixDescribe, posixTest } from "../../platform/testing.ts";

const windows = process.platform === "win32";

const NO_HOLD = "a Loop's command starts at once, with no hold before it runs (ENG-1110)";

/** A test of the hold before a command runs. */
export const heldTest = posixTest(NO_HOLD);

export const heldDescribe = posixDescribe(NO_HOLD);

/** `posix` under `/bin/sh`; `cmd` under `cmd.exe`, where Windows runs a Loop's command. */
export const shell = (posix: string, cmd: string): string => (windows ? cmd : posix);

/**
 * How a child ended: its signal, or its exit code. Windows has no signals: a kill there is
 * `TerminateProcess`, which taskkill /F ends with exit code 1.
 */
export const endOf = (child: Bun.Subprocess): string =>
  child.signalCode ?? `exit ${child.exitCode}`;

/** What `endOf` reads for a child that was killed outright. */
export const KILLED = windows ? "exit 1" : "SIGKILL";
