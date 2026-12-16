import { hostPlatform, isEmbeddedPath } from "../../platform/index.ts";
import { FsFailure } from "../fs.ts";
import type { Reply, Request } from "./cursor.ts";

export const directoryWorker = {
  start() {
    const source = new URL("./directoryWorker.ts", import.meta.url);

    const url = isEmbeddedPath(source.pathname)
      ? new URL("./files/archive/directoryWorker.js", import.meta.url)
      : source;

    return new Worker(url.href, { smol: true });
  },
};

// One scan, one Worker, one outstanding batch. Never terminate inside native code:
// Bun doesn't unwind a killed Worker's finally blocks to close raw FFI handles.
export const directorySession = (signal: AbortSignal) => {
  const worker = directoryWorker.start();
  const closed = Promise.withResolvers<void>();
  // A stop message alone cannot prevent the next syscall in a synchronous batch.
  const stop = new Int32Array(new SharedArrayBuffer(4));
  let pending: PromiseWithResolvers<Exclude<Reply, "closed">> | undefined;
  let failure: Error | undefined;
  let active = false;

  const fail = (cause: Error) => {
    failure = cause;
    pending?.reject(cause);
    closed.resolve();
  };

  worker.onerror = (event) => {
    fail(new Error(event.message));
    worker.terminate();
  };

  worker.addEventListener("close", function onClose() {
    fail(new Error("Directory worker exited"));
  });
  worker.onmessage = ({ data }: MessageEvent<Reply>) => {
    if (data === "closed") {
      closed.resolve();
      worker.terminate();
    } else pending?.resolve(data);
  };

  const abort = () => {
    Atomics.store(stop, 0, 1);
    pending?.reject(signal.reason);
  };

  signal.addEventListener("abort", abort);

  async function* read(path: string) {
    do {
      signal.throwIfAborted();

      if (failure) throw failure;
      active = true;
      pending = Promise.withResolvers<Exclude<Reply, "closed">>();
      worker.postMessage({ path, platform: hostPlatform(), stop } satisfies Request);
      const reply = await pending.promise;
      pending = undefined;

      if ("code" in reply) throw new FsFailure(path, reply.code, reply.message);
      active = !reply.done;
      yield* reply.children;
    } while (active);
  }

  const close = async () => {
    signal.removeEventListener("abort", abort);

    if (!active || failure) {
      worker.terminate();

      return;
    }

    Atomics.store(stop, 0, 1);
    worker.postMessage(null);
    worker.unref();

    // A stalled syscall cannot be interrupted. Let it close in the background when it returns.
    if (!pending) await Promise.race([closed.promise, Bun.sleep(50)]);
  };

  return { read, close };
};
