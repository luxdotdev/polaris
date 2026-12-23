import { resolve } from "node:path";
import { localEndpoint } from "@polaris/protocol/endpoint";

const withDeadline = async <A>(promise: Promise<A>, ms: number, message: string) => {
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

const drain = (stream: ReadableStream<Uint8Array>, onText?: (tail: string) => void) => {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let tail = "";

  const closed = (async () => {
    try {
      for (;;) {
        const chunk = await reader.read();

        if (chunk.done) return;
        const text = tail + decoder.decode(chunk.value, { stream: true });
        tail = text.slice(-16_384);
        onText?.(text);
      }
    } finally {
      reader.releaseLock();
    }
  })();

  return { closed, cancel: () => (stream.locked ? reader.cancel() : undefined), tail: () => tail };
};

/** Run a real Daemon with the scripted Harness and an isolated Polaris home. */
export const withTestDaemon = async <A>(home: string, run: (socket: string) => Promise<A>) => {
  const socket = localEndpoint(home);

  const daemon = Bun.spawn(
    [process.execPath, resolve(import.meta.dir, "../main.ts"), "serve", "--foreground"],
    {
      env: {
        ...process.env,
        POLARIS_HOME: home,
        POLARIS_HOST_SOCKET: socket,
        POLARIS_BENCH_HARNESS: "1",
        POLARIS_SESSION_ID: undefined,
        POLARIS_BINARY: undefined,
      },
      stdout: "pipe",
      stderr: "pipe",
    }
  );

  const ready = Promise.withResolvers<void>();

  const stdout = drain(daemon.stdout, (tail) => {
    if (tail.includes("Daemon listening on")) ready.resolve();
  });

  const stderr = drain(daemon.stderr);
  const drained = Promise.allSettled([stdout.closed, stderr.closed]);

  try {
    await withDeadline(
      Promise.race([
        ready.promise,
        stdout.closed.then(() => {
          throw new Error("Daemon stdout closed before listening");
        }),
        daemon.exited.then((code) => {
          throw new Error(`Daemon exited before listening (status ${code})`);
        }),
      ]),
      15_000,
      "Daemon did not report listening within 15 s"
    );

    return await run(socket);
  } catch (cause) {
    throw new Error(
      `Test Daemon ${daemon.pid} failed\nstdout:\n${stdout.tail()}\nstderr:\n${stderr.tail()}`,
      {
        cause,
      }
    );
  } finally {
    try {
      daemon.kill("SIGTERM");
      await withDeadline(
        daemon.exited,
        5_000,
        `Daemon ${daemon.pid} did not exit after SIGTERM`
      ).catch(() => {
        daemon.kill("SIGKILL");

        return withDeadline(
          daemon.exited,
          10_000,
          `Daemon ${daemon.pid} did not exit after SIGKILL`
        );
      });
    } finally {
      await withDeadline(
        Promise.allSettled([stdout.cancel(), stderr.cancel(), drained]),
        5_000,
        `Daemon ${daemon.pid} log readers did not close`
      );
    }
  }
};
