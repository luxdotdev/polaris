import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readlinkSync,
  readSync,
  realpathSync,
} from "node:fs";
import { join } from "node:path";
import { Option, Schema } from "effect";

const SESSION_ID = /^[A-Za-z0-9_-]{1,64}$/;

const MAX_TAIL_BYTES = 256 * 1024;

const decodeModelCall = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.Literal("model_call"),
      data: Schema.Struct({
        purpose: Schema.String,
        outcome: Schema.String,
        finish: Schema.NullOr(Schema.String),
        failure: Schema.Unknown,
        retry_after_s: Schema.Unknown,
      }),
    })
  )
);

const matchesOpenPath = (fd: number, path: string) => {
  if (process.platform === "darwin") return realpathSync(`/dev/fd/${fd}`) === path;

  if (process.platform === "linux") return readlinkSync(`/proc/self/fd/${fd}`) === path;

  return true;
};

const readJournal = <A>(path: string, read: (fd: number) => A): A | null => {
  try {
    if (!lstatSync(path).isFile() || realpathSync(path) !== path) return null;
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);

    try {
      return matchesOpenPath(fd, path) ? read(fd) : null;
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
};

const journalPath = (home: string, sessionId: string) => {
  if (!SESSION_ID.test(sessionId)) return null;

  try {
    return join(realpathSync(home), "sessions", "v2", sessionId, "log.jsonl");
  } catch {
    return null;
  }
};

const journalTip = (path: string) => {
  try {
    if (lstatSync(path, { throwIfNoEntry: false }) === undefined) return "missing";

    return readJournal(path, (fd) => {
      // Windows file ids pass 2^53: as numbers, two files can compare equal.
      const stat = fstatSync(fd, { bigint: true });

      return stat.isFile() ? stat : null;
    });
  } catch {
    return null;
  }
};

const readTail = (fd: number, offset: number, end: number) => {
  const start = Math.max(offset, end - MAX_TAIL_BYTES);
  const bytes = Buffer.alloc(end - start);
  let cursor = 0;

  while (cursor < bytes.length) {
    const length = readSync(fd, bytes, cursor, bytes.length - cursor, start + cursor);

    if (length === 0) return [];
    cursor += length;
  }

  const lines = bytes.toString("utf8").split("\n");

  if (lines.pop() !== "") return []; // A truncated tail cannot confirm which call failed.

  if (start !== offset) lines.shift();

  return lines;
};

const failedModelCall = (lines: ReadonlyArray<string>) => {
  const last = lines.findLast((line) => line.includes('"type":"model_call"'));

  if (last === undefined) return false;
  const call = Option.getOrNull(decodeModelCall(last))?.data;

  return (
    call?.purpose === "turn" &&
    call.outcome === "completed" &&
    call.finish === "provider_error" &&
    call.failure === null &&
    call.retry_after_s === null
  );
};

/** The last model call appended by this prompt, never evidence left by an earlier prompt. */
export const fxProviderJournal = (home: string, sessionId: string) => () => {
  const path = journalPath(home, sessionId);
  const before = path === null ? null : journalTip(path);

  return () => {
    if (path === null || before === null) return false;
    const offset = before === "missing" ? 0 : Number(before.size);

    return (
      readJournal(path, (fd) => {
        const after = fstatSync(fd, { bigint: true });
        const size = Number(after.size);

        const sameFile =
          before === "missing" || (after.dev === before.dev && after.ino === before.ino);

        return (
          after.isFile() && sameFile && size > offset && failedModelCall(readTail(fd, offset, size))
        );
      }) === true
    );
  };
};
