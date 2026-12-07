import { dirname, isAbsolute } from "node:path";
import { collectUntilRetired, runOwnedCommand } from "../../platform/reaper/command.ts";
import { spawnOwnedProcess } from "../../platform/reaper/index.ts";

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

  const owned = spawnOwnedProcess([binary, "usage", "--json"], {
    cwd: dirname(binary),
    env: options.env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
  });

  const { child } = owned;
  const reader = child.stdout.getReader();

  try {
    return await collectUntilRetired(
      owned,
      { signal, timeoutMs: options.timeoutMs ?? TIMEOUT_MS },
      async () => {
        const text = await readOutput(() => reader.read(), options.maxBytes ?? MAX_BYTES);

        return text !== null && (await child.exited) === 0 ? text : null;
      },
      () => null
    );
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
};

/** Untrusted output, exit failures and spawn errors never enter the Effect's error channel. */
export const usageCommand = (binary: string, options: CommandOptions) =>
  runOwnedCommand(
    (signal) => collect(binary, options, signal),
    () => null
  );
