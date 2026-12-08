import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readlinkSync,
  readSync,
  realpathSync,
} from "node:fs";
import { join } from "node:path";
import type { FxCommandOutput, FxCommandResult } from "./fxCommandResult.ts";

const SESSION_ID = /^[A-Za-z0-9_-]{1,64}$/;

const REPLAY_REF = /^fx-command-replay-[0-9a-f]{12}-([0-9a-f]{64})\.bin$/;

const MAGIC = Buffer.from("FXRPLY01");

const FRAME_HEADER_BYTES = 9;

const MAX_REPLAY_BYTES = 1024 * 1024;

// Bind the open descriptor to the expected path where the OS exposes it (ADR 0011).
const matchesOpenPath = (fd: number, path: string) => {
  if (process.platform === "darwin") return realpathSync(`/dev/fd/${fd}`) === path;

  if (process.platform === "linux") return readlinkSync(`/proc/self/fd/${fd}`) === path;

  return true;
};

const readBlob = (path: string) => {
  if (realpathSync(path) !== path) return null;
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);

  try {
    const stat = fstatSync(fd);

    if (!stat.isFile() || stat.size > MAX_REPLAY_BYTES || !matchesOpenPath(fd, path)) return null;
    const buffer = Buffer.alloc(stat.size);
    let offset = 0;

    while (offset < buffer.length) {
      const read = readSync(fd, buffer, offset, buffer.length - offset, offset);

      if (read === 0) return null;
      offset += read;
    }

    return buffer;
  } finally {
    closeSync(fd);
  }
};

/** FXRPLY01 replays stdout/stderr byte frames in capture order, not in ACP delivery order. */
const decodeReplay = (buffer: Buffer, result: FxCommandResult): string | null => {
  if (!buffer.subarray(0, MAGIC.length).equals(MAGIC)) return null;
  const chunks: Array<Buffer> = [];
  let stdout = 0;
  let stderr = 0;
  let offset = MAGIC.length;

  while (offset < buffer.length) {
    if (buffer.length - offset < FRAME_HEADER_BYTES) return null;
    const channel = buffer[offset];
    const size = buffer.readBigUInt64LE(offset + 1);
    offset += FRAME_HEADER_BYTES;

    if ((channel !== 0 && channel !== 1) || size > BigInt(buffer.length - offset)) return null;
    const length = Number(size);
    chunks.push(buffer.subarray(offset, offset + length));
    offset += length;

    if (channel === 0) stdout += length;
    else stderr += length;
  }

  if (stdout !== result.stdout_bytes || stderr !== result.stderr_bytes) return null;

  return Buffer.concat(chunks, stdout + stderr).toString("utf8");
};

/** Resolve only the final frame's content-addressed blob in the active fx session. */
export const fxCommandReplay =
  (home: string, sessionId: string): FxCommandOutput =>
  (result) => {
    if (!SESSION_ID.test(sessionId) || result.truncated) return null;

    if (result.stdout_bytes === 0 && result.stderr_bytes === 0) return "";
    const digest = REPLAY_REF.exec(result.output_file ?? "")?.[1];

    if (digest === undefined) return null;

    try {
      const blob = readBlob(join(realpathSync(home), "sessions", "v2", sessionId, "blobs", digest));

      if (blob === null || createHash("sha256").update(blob).digest("hex") !== digest) return null;

      return decodeReplay(blob, result);
    } catch {
      return null;
    }
  };
