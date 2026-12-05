/**
 * The gateway's log: one JSON line per event (README: What it stores and logs). Fields are
 * metadata only; names, addresses, tokens and anything a tool carried never reach it.
 */
export type LogValue = string | number | boolean | null;

export type LogEvent =
  | "gateway.start"
  | "gateway.request"
  | "gateway.link"
  | "gateway.registry"
  | "gateway.refused";

export type Log = (event: LogEvent, fields?: Readonly<Record<string, LogValue>>) => void;

/** Writes each line to stdout, with the time first. */
export const stdoutLog: Log = (event, fields = {}) => {
  process.stdout.write(`${JSON.stringify({ time: new Date().toISOString(), event, ...fields })}\n`);
};

/** Keeps the lines in memory, for tests. */
export const memoryLog = () => {
  const lines: Array<{ readonly event: LogEvent } & Readonly<Record<string, LogValue>>> = [];
  const log: Log = (event, fields = {}) => lines.push({ event, ...fields });

  return { log, lines };
};
