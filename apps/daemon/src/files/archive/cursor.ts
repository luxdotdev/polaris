import type { PlatformFacts } from "../../platform/detect.ts";
import type { Child, ReadDirectory } from "./directory.ts";

declare const self: Worker;

export type Reply =
  | { children: Child[]; done: boolean }
  | { code: string; message: string }
  | "closed";

async function* batches(
  read: ReadDirectory,
  path: string,
  stopped: () => boolean
): AsyncGenerator<Child[], Child[]> {
  let batch: Child[] = [];

  if (stopped()) return [];

  for await (const child of read(path)) {
    if (stopped()) break;
    batch.push(child);

    if (batch.length === 128) {
      yield batch;

      if (stopped()) return [];
      batch = [];
    }
  }

  return batch;
}

// A pull either starts a directory or resumes its cursor. Only stop may overlap a pull;
// async generator return() queues behind next() and runs the native cursor's finally.
export const directoryCursor = (read: ReadDirectory, stopped = () => false) => {
  let cursor: ReturnType<typeof batches> | undefined;

  return async (path: string | null): Promise<Reply> => {
    if (path === null) {
      await cursor?.return([]);
      cursor = undefined;

      return "closed";
    }

    cursor ??= batches(read, path, stopped);

    try {
      const { value, done } = await cursor.next();

      if (done) cursor = undefined;

      return { children: value, done: !!done };
    } catch (cause) {
      const { toFsFailure } = await import("../fs.ts");
      const { code, message } = toFsFailure(path, cause);

      return { code, message };
    }
  };
};

export type Request = {
  path: string;
  platform: PlatformFacts;
  stop: Int32Array<SharedArrayBuffer>;
} | null;

export const serveDirectory = (load: (platform: PlatformFacts) => ReadDirectory) => {
  let pull: ReturnType<typeof directoryCursor> | undefined;
  const send = (reply: Reply) => self.postMessage(reply);
  self.onmessage = ({ data }: MessageEvent<Request>) => {
    if (data !== null)
      pull ??= directoryCursor(load(data.platform), () => Atomics.load(data.stop, 0) !== 0);

    if (!pull) return send("closed");
    void pull(data?.path ?? null).then(send);
  };
};
