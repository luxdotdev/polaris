/**
 * The Loop tests' commands and process probes on each Host: a Loop's command runs under
 * `/bin/sh`, and under `cmd.exe` on Windows, which has no hold and no process groups yet.
 */
import { posixDescribe, posixTest } from "../../platform/testing.ts";

export const windows = process.platform === "win32";

const NO_HOLD = "a Loop's command starts at once, with no hold before it runs (ENG-1110)";

/** A test of the hold before a command runs. */
export const heldTest = posixTest(NO_HOLD);

export const heldDescribe = posixDescribe(NO_HOLD);

/** A test of what a process group reaches, or of a descendant leaving it. */
export const groupTest = posixTest("a Loop's command has no process group (ENG-1110)");

/** `posix` under `/bin/sh`; `cmd` under `cmd.exe`, where Windows runs a Loop's command. */
export const shell = (posix: string, cmd: string): string => (windows ? cmd : posix);

/** Appends `run` to `log`, waits until `go` exists, and passes. */
export const runUntil = (log: string, go: string): string =>
  shell(
    `echo run >> ${log}; while [ ! -f ${go} ]; do sleep 0.02; done; exit 0`,
    `echo run>>${log}&for /l %i in (0,0,1) do @if exist ${go} exit 0`
  );

/** `text` with cmd.exe's CRLF line ends read as LF. */
export const lf = (text: string): string => text.replaceAll("\r\n", "\n");

/**
 * How a child ended: its signal, or its exit code. Windows has no signals: a kill there is
 * `TerminateProcess`, which taskkill /F ends with exit code 1.
 */
export const endOf = (child: Bun.Subprocess): string =>
  child.signalCode ?? `exit ${child.exitCode}`;

/** What `endOf` reads for a child that was killed outright. */
export const KILLED = windows ? "exit 1" : "SIGKILL";

/** Counts every process but the probe's whose command line holds `$env:POLARIS_PROBE`. */
const WINDOWS_COUNT =
  "@(Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine.Contains($env:POLARIS_PROBE) }).Count";

/** How many processes on this Host carry `text` in their command line. */
export const spawnedWith = (text: string): number => {
  if (!windows)
    return Bun.spawnSync(["pgrep", "-f", text]).stdout.toString().split("\n").filter(Boolean)
      .length;

  const probe = Bun.spawnSync(["powershell.exe", "-NoProfile", "-Command", WINDOWS_COUNT], {
    env: { ...process.env, POLARIS_PROBE: text },
  });

  if (!probe.success) throw new Error(`the process probe failed: ${probe.stderr.toString()}`);

  return Number(probe.stdout.toString().trim());
};
