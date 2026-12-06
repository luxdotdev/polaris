import { open } from "node:fs/promises";
import { join } from "node:path";
import { scrubCredentials } from "@polaris/protocol";
import { Effect } from "effect";
import { InspectionError } from "./relay.ts";

export const LOG_CAP = 12_000;

/** Whole lines from the end up to the cap, saying how many of those asked for are shown. */
const capped = (lines: ReadonlyArray<string>) => {
  if (lines.length === 0) return "No recent lines.";
  let start = lines.length - 1;
  let length = lines[start]!.length;

  while (start > 0 && length + 1 + lines[start - 1]!.length <= LOG_CAP)
    length += 1 + lines[--start]!.length;

  const kept = lines.slice(start);
  const last = kept.length === 1 && length > LOG_CAP;
  const body = last ? kept[0]!.slice(-LOG_CAP).toWellFormed() : kept.join("\n");

  if (start === 0 && !last) return body;

  return `${last ? `Showing the last ${LOG_CAP} characters of the newest line` : `Showing the last ${kept.length} of ${lines.length} lines`}; the text is capped at ${LOG_CAP} characters.\n${body}`;
};

/** Seek to a bounded suffix, never load a service log in full. */
const tail = async (path: string, count: number) => {
  const file = await open(path, "r").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });

  if (file === null) return "No log file yet.";

  try {
    const size = (await file.stat()).size;
    const start = Math.max(0, size - 65536);
    const buffer = Buffer.alloc(Math.min(size, 65536));
    const { bytesRead } = await file.read(buffer, 0, buffer.length, start);
    const lines = buffer.subarray(0, bytesRead).toString("utf8").split(/\r?\n/);

    if (lines.at(-1) === "") lines.pop();

    if (start > 0 && lines.length > 1) lines.shift();

    return capped(lines.slice(-count).map((line) => scrubCredentials(line)));
  } finally {
    await file.close();
  }
};

export const recentDaemonLogs = (directory: string, lines: number, stream: "stdout" | "stderr") =>
  Effect.tryPromise({
    try: () =>
      tail(join(directory, stream === "stdout" ? "daemon.out.log" : "daemon.err.log"), lines),
    catch: () => new InspectionError({ message: "The Daemon log couldn't be read" }),
  });
