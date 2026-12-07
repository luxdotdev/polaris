import { dirname, isAbsolute } from "node:path";
import { Effect } from "effect";
import { executableOf } from "../../platform/executable.ts";
import { killTree, ownProcessGroup } from "../../platform/processes.ts";
import { childEnv } from "../../service/childEnv.ts";

const TIMEOUT_MS = 15_000;

const MAX_BYTES = 1024 * 1024;

type Env = Readonly<Record<string, string | undefined>>;

interface CommandOptions {
  readonly env: Env;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
}

const readOutput = async (
  read: () => Promise<IteratorResult<Uint8Array, Uint8Array | undefined>>,
  maxBytes: number
) => {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let text = "";
  let bytes = 0;

  for (;;) {
    const chunk = await read();

    if (chunk.done) return text + decoder.decode();
    bytes += chunk.value.byteLength;

    if (bytes > maxBytes) return null;
    text += decoder.decode(chunk.value, { stream: true });
  }
};

const collect = async (binary: string, options: CommandOptions, signal: AbortSignal) => {
  if (!isAbsolute(binary)) return null;

  const child = Bun.spawn([executableOf(binary), "usage", "--json"], {
    cwd: dirname(binary),
    env: childEnv(options.env),
    detached: ownProcessGroup(),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
  });

  const reader = child.stdout.getReader();
  let stopping: Promise<void> | undefined;

  const stop = () => {
    if (stopping !== undefined) return;
    stopping = killTree(child.pid, "SIGKILL").then(() => {
      if (child.exitCode === null) child.kill("SIGKILL");
    });
    void reader.cancel().catch(() => undefined);
  };

  const timer = setTimeout(stop, options.timeoutMs ?? TIMEOUT_MS);
  signal.addEventListener("abort", stop, { once: true });

  try {
    const text = await readOutput(() => reader.read(), options.maxBytes ?? MAX_BYTES);

    if (text === null) stop();
    const code = await child.exited;

    return stopping === undefined && code === 0 ? text : null;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);

    if (child.exitCode === null) stop();
    await stopping;
    await child.exited;
    reader.releaseLock();
  }
};

/** Untrusted output, exit failures and spawn errors never enter the Effect's error channel. */
export const usageCommand = (binary: string, options: CommandOptions) =>
  Effect.promise((signal) => collect(binary, options, signal).catch(() => null));
