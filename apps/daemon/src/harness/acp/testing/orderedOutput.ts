import { writeSync } from "node:fs";
import { Schema } from "effect";

/** Bytes written, or a thrown errno error, as `fs.writeSync` reports them. */
export type WriteFd = (bytes: Uint8Array, offset: number) => number;

/** The errors a full macOS Unix-domain socket returns instead of blocking. */
const isTransient = Schema.is(
  Schema.Struct({ code: Schema.Literals(["EAGAIN", "EWOULDBLOCK", "ENOBUFS"]) })
);

/**
 * Writes lines to a descriptor in order, finishing partial writes and retrying the
 * errors a full macOS Unix-domain socket returns (ENOBUFS, EAGAIN) instead of crashing.
 */
export const orderedOutput = (
  write: WriteFd = (bytes, offset) => writeSync(1, bytes, offset),
  wait?: () => Promise<void>
) => {
  let tail: Promise<void> = Promise.resolve();

  const writeAll = async (bytes: Uint8Array) => {
    let offset = 0;

    while (offset < bytes.length) {
      try {
        offset += write(bytes, offset);
      } catch (error) {
        if (!isTransient(error)) throw error;

        if (wait === undefined) await Bun.sleep(5);
        else await wait();
      }
    }
  };

  return {
    send: (line: string) => {
      const bytes = Buffer.from(line);
      tail = tail.then(() => writeAll(bytes));
    },
    /** Resolves once every line sent so far is written. */
    flushed: () => tail,
  };
};
