import { crc32 } from "node:zlib";
import type { ArchiveChunk } from "@polaris/protocol";
import { noteFileRead } from "../../memory/fileReads.ts";
import { FsFailure } from "../fs.ts";
import { checkEntry, type Entry, openEntry, scanFolder } from "./tree.ts";
import { descriptor, endRecord, header } from "./zip.ts";

const CHUNK_SIZE = 128 * 1024;

/** Coalesce small entries and directory records; a yielded buffer is never reused. */
class Output {
  bytes = new Uint8Array(CHUNK_SIZE);
  used = 0;
  sent = 0;
  entriesDone = 0;
  read = 0;
  constructor(readonly entriesTotal: number) {}

  get offset() {
    return this.sent + this.used;
  }

  flush(): ArchiveChunk {
    const bytes = this.bytes.subarray(0, this.used);
    this.sent += this.used;
    this.used = 0;
    this.bytes = new Uint8Array(CHUNK_SIZE);

    return {
      bytes,
      bytesDone: this.sent,
      entriesDone: this.entriesDone,
      entriesTotal: this.entriesTotal,
    };
  }

  *record(bytes: Uint8Array) {
    if (this.used + bytes.length > CHUNK_SIZE) yield this.flush();
    this.bytes.set(bytes, this.used);
    this.used += bytes.length;
  }
}

async function* fileData(root: string, entry: Entry, out: Output, signal: AbortSignal) {
  const file = await openEntry(root, entry);
  let read = 0;

  try {
    while (read < entry.size) {
      if (out.used === CHUNK_SIZE) {
        // Reject a mixed fragment before it leaves the Daemon, not just at the end of the file.
        await checkEntry(root, entry, file);
        yield out.flush();
      }

      signal.throwIfAborted();
      const length = Math.min(CHUNK_SIZE - out.used, entry.size - read);
      const { bytesRead } = await file.read(out.bytes, out.used, length, null);

      if (bytesRead === 0) throw new FsFailure(root, "ESTALE", `File shrank: ${entry.name}`);
      entry.crc = crc32(out.bytes.subarray(out.used, out.used + bytesRead), entry.crc);
      out.used += bytesRead;
      read += bytesRead;
    }

    await checkEntry(root, entry, file);
  } finally {
    await file.close();
    out.read += read;
  }

  yield* out.record(descriptor(entry));
}

export async function* archiveFolder(
  path: string,
  signal: AbortSignal
): AsyncGenerator<ArchiveChunk, void> {
  const { root, entries } = await scanFolder(path, signal);
  const out = new Output(entries.length);

  try {
    for (const entry of entries) {
      signal.throwIfAborted();
      entry.offset = out.offset;
      yield* out.record(header(entry, false));

      if (!entry.name.endsWith("/")) yield* fileData(root, entry, out, signal);
      out.entriesDone++;
    }

    const offset = out.offset;

    for (const entry of entries) yield* out.record(header(entry, true));
    yield* out.record(endRecord(entries.length, offset, out.offset - offset));
    yield out.flush();
  } finally {
    noteFileRead(out.read);
  }
}
