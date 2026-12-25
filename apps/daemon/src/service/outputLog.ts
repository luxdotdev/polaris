/**
 * The service's stdout log (ENG-1151): lines carry the date, and `daemon.out.log` rolls over to
 * `daemon.out.1.log` past a size. The check runs as lines are written, never on a timer.
 */
import {
  type BigIntStats,
  copyFileSync,
  fstatSync,
  ftruncateSync,
  statSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { Cause, Logger, References } from "effect";
import { liveRedaction, shownLogParts } from "../secrets/liveRedaction.ts";

export const OUTPUT_LOG = "daemon.out.log";

export const OUTPUT_LOG_PREVIOUS = "daemon.out.1.log";

const DEFAULT_MAX_BYTES = 8 * 1024 * 1024;

/** Lines between size checks: an `fstat` per line would be waste. */
const DEFAULT_CHECK_EVERY = 64;

const pad = (value: number, width = 2) => value.toString().padStart(width, "0");

/** Local time with its date: `2026-12-05 10:27:00.809`. */
export const logStamp = (date: Date) =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
  `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;

export interface OutputRotation {
  /** Called after each line; rolls the file over once it has grown past the limit. */
  readonly wrote: () => void;
}

export interface OutputRotationOptions {
  /** The logs directory the service redirects stdout into. */
  readonly dir: string;
  readonly fd?: number;
  readonly maxBytes?: number;
  readonly checkEvery?: number;
  readonly platform?: NodeJS.Platform;
  readonly now?: () => Date;
}

const NO_ROTATION: OutputRotation = { wrote: () => {} };

/** `files/sameFile.ts`, written out: the Daemon loads this file at startup, and not that one. */
const sameFile = (a: BigIntStats, b: BigIntStats) => a.dev === b.dev && a.ino === b.ino;

const statsOf = (fd: number, path: string) => {
  try {
    return { open: fstatSync(fd, { bigint: true }), named: statSync(path, { bigint: true }) };
  } catch {
    return null;
  }
};

/**
 * Copy, then truncate in place: launchd, systemd and the shell hold the file open in append
 * mode, so the next write lands at its new start. Off when stdout isn't that file, or on Windows.
 */
export const outputRotation = ({
  dir,
  fd = 1,
  maxBytes = DEFAULT_MAX_BYTES,
  checkEvery = DEFAULT_CHECK_EVERY,
  platform = process.platform,
  now = () => new Date(),
}: OutputRotationOptions): OutputRotation => {
  const path = join(dir, OUTPUT_LOG);
  const stats = statsOf(fd, path);

  // Windows' `>>` doesn't append after a truncate, so the file would fill with zeros.
  if (platform === "win32" || !stats?.open.isFile() || !sameFile(stats.open, stats.named)) {
    return NO_ROTATION;
  }

  let enabled = true;
  // The first line checks at once, so a Daemon starting on an oversized log rolls it over.
  let lines = checkEvery - 1;

  const rotate = () => {
    copyFileSync(path, join(dir, OUTPUT_LOG_PREVIOUS));
    ftruncateSync(fd, 0);
    const marker = `[${logStamp(now())}] INFO: ${OUTPUT_LOG} rolled over; earlier lines are in ${OUTPUT_LOG_PREVIOUS}\n`;
    writeSync(fd, marker);

    // Without append mode the write went to the old offset: stop rather than pad the file again.
    if (fstatSync(fd).size !== Buffer.byteLength(marker)) enabled = false;
  };

  const wrote = () => {
    if (!enabled) return;
    lines += 1;

    if (lines < checkEvery) return;
    lines = 0;

    try {
      if (fstatSync(fd).size > maxBytes) rotate();
    } catch {
      enabled = false;
    }
  };

  return { wrote };
};

/** Effect's default console logger with a dated stamp and live secrets redacted, telling `rotation` after each line. */
export const daemonLogger = (rotation: OutputRotation): Logger.Logger<unknown, void> =>
  Logger.make(({ cause, date, fiber, logLevel, message }) => {
    const parts: Array<unknown> = Array.isArray(message) ? Array.from<unknown>(message) : [message];

    if (cause.reasons.length > 0) parts.push(Cause.pretty(cause));

    const annotations = fiber.getRef(References.CurrentLogAnnotations);

    if (Object.keys(annotations).length > 0) parts.push(annotations);

    const spans = fiber
      .getRef(References.CurrentLogSpans)
      .map(([label, start]) => ` ${label}=${date.getTime() - start}ms`)
      .join("");

    const head = `[${logStamp(date)}] ${logLevel.toUpperCase()} (#${fiber.id})${spans}:`;

    // A live secret in any part, an error's own fields included, never reaches the file (ADR 0089).
    const shown = liveRedaction() === null ? parts : [shownLogParts(parts)];

    if (fiber.getRef(References.LogToStderr)) console.error(head, ...shown);
    else console.log(head, ...shown);

    rotation.wrote();
  });
