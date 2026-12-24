import { dirname, isAbsolute } from "node:path";
import { Effect } from "effect";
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

export interface UsageAnswer {
  readonly exitCode: number;
  readonly stdout: string;
  /** Empty on exit 0, where it isn't waited for. */
  readonly stderr: string;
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

const unreadable = () => null;

const collect = async (
  binary: string,
  options: CommandOptions,
  signal: AbortSignal
): Promise<UsageAnswer | null> => {
  if (!isAbsolute(binary)) return null;

  const owned = spawnOwnedProcess([binary, "usage", "--json"], {
    cwd: dirname(binary),
    env: options.env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });

  const { child } = owned;
  const reader = child.stdout.getReader();
  const errors = child.stderr.getReader();

  try {
    return await collectUntilRetired(
      owned,
      { signal, timeoutMs: options.timeoutMs ?? TIMEOUT_MS },
      async () => {
        const maxBytes = options.maxBytes ?? MAX_BYTES;
        const failure = readOutput(() => errors.read(), maxBytes).catch(unreadable);
        const stdout = await readOutput(() => reader.read(), maxBytes);

        if (stdout === null) return null;
        const exitCode = await child.exited;

        if (exitCode === 0) return { exitCode, stdout, stderr: "" };
        const stderr = await failure;

        return stderr === null ? null : { exitCode, stdout, stderr };
      },
      () => null
    );
  } finally {
    for (const stream of [reader, errors]) {
      await stream.cancel().catch(() => undefined);
      stream.releaseLock();
    }
  }
};

/**
 * The CLI's answer, a failed exit's too; null when it gave none. Untrusted output and spawn
 * errors never enter the Effect's error channel.
 */
export const usageAnswer = (binary: string, options: CommandOptions) =>
  runOwnedCommand(
    (signal) => collect(binary, options, signal),
    () => null
  );

/** What the CLI printed when it exited 0; null for anything else. */
export const usageCommand = (binary: string, options: CommandOptions) =>
  Effect.map(usageAnswer(binary, options), (answer) =>
    answer?.exitCode === 0 ? answer.stdout : null
  );
