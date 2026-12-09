import { realpath, stat } from "node:fs/promises";
import { TerminalCompletionError, type TerminalCompletionGenerate } from "@polaris/protocol";
import { Effect, Result } from "effect";
import { isWithin, resolveHostPath } from "../../files/fs.ts";
import { runOwnedCommand } from "../../platform/reaper/command.ts";
import type { Terminals } from "../Terminals.ts";
import {
  type Output,
  type Request,
  type Result as GeneratorResult,
  runGenerator,
} from "./command.ts";
import { abortError, failed, timedOut } from "./errors.ts";
import { GeneratorRequests } from "./requests.ts";

type Response = typeof TerminalCompletionGenerate.successSchema.Type;

const MAX_INPUT_BYTES = 64 * 1024;

const CACHE_TTL_MS = 2_000;

const CACHE_ENTRIES = 32;

class GeneratorCache {
  private readonly entries = new Map<string, { output: Output; expires: number }>();

  constructor(private readonly now: () => number) {}

  get(key: string) {
    const entry = this.entries.get(key);

    if (entry === undefined) return undefined;
    this.entries.delete(key);

    if (entry.expires <= this.now()) return undefined;
    this.entries.set(key, entry);

    return entry.output;
  }

  put(key: string, output: Output) {
    this.entries.set(key, { output, expires: this.now() + CACHE_TTL_MS });
    const oldest = this.entries.keys().next();

    if (this.entries.size > CACHE_ENTRIES && !oldest.done) this.entries.delete(oldest.value);
  }
}

const directory = Effect.fnUntraced(function* (cwd: string) {
  return yield* Effect.tryPromise({
    try: async (signal) => {
      const target = await realpath(cwd);
      signal.throwIfAborted();

      if (!(await stat(target)).isDirectory()) throw new Error("Not a directory");

      return target;
    },
    catch: () =>
      new TerminalCompletionError({
        message: `Generator cwd is not an existing directory: ${cwd}`,
      }),
  });
});

type Terminal = Effect.Success<ReturnType<Terminals["Service"]["completionContext"]>>;

interface Options {
  readonly resolveDirectory?: typeof directory;
  readonly now?: () => number;
}

/** One coordinator per Daemon: only an in-flight request sets a deadline. */
export const terminalCompletion = (
  terminals: Pick<Terminals["Service"], "completionContext">,
  { resolveDirectory = directory, now = () => performance.now() }: Options = {}
) => {
  const requests = new GeneratorRequests<GeneratorResult>();
  const cache = new GeneratorCache(now);
  const latest = new Map<string, AbortController>();

  const run = async (
    request: Request,
    terminal: Terminal,
    slotKey: string,
    signal: AbortSignal
  ): Promise<Response | TerminalCompletionError> => {
    const requestedCwd = resolveHostPath(request.cwd);

    const key = JSON.stringify([
      request.terminalId,
      requestedCwd,
      request.script,
      terminal.environment,
    ]);

    const cached = cache.get(key);

    if (cached !== undefined) return { ...cached, cached: true };

    const prepared = await Effect.runPromise(Effect.result(resolveDirectory(requestedCwd)), {
      signal,
    });

    if (Result.isFailure(prepared)) return prepared.failure;
    const cwd = prepared.success;

    if (!isWithin(terminal.cwd, cwd))
      return new TerminalCompletionError({
        message: "Generator cwd is outside the Terminal's start directory",
      });

    const output = await requests.run(
      request.terminalId,
      slotKey,
      (active) => runGenerator(request.script, cwd, terminal.environment, active),
      signal
    );

    if (output instanceof TerminalCompletionError) return output;

    if (output.exitCode === 0) cache.put(key, output);

    return { ...output, cached: false };
  };

  const runRequest = async (
    request: Request,
    terminal: Terminal,
    slotKey: string,
    rpc: AbortSignal
  ) => {
    const key = JSON.stringify([request.terminalId, slotKey]);
    const controller = new AbortController();
    latest.get(key)?.abort();
    latest.set(key, controller);
    const signal = AbortSignal.any([controller.signal, rpc, terminal.ended]);

    const timer = setTimeout(
      () => controller.abort(timedOut()),
      Math.min(request.timeoutMs ?? 1_000, 5_000)
    );

    try {
      return signal.aborted ? abortError(signal) : await run(request, terminal, slotKey, signal);
    } catch (error) {
      if (signal.aborted) return abortError(signal);
      throw error;
    } finally {
      clearTimeout(timer);

      if (latest.get(key) === controller) latest.delete(key);
    }
  };

  const generate = Effect.fn("TerminalCompletion.generate")(function* (request: Request) {
    const encoded = JSON.stringify([request.cwd, request.script, request.cacheKey]);

    if (Buffer.byteLength(encoded) > MAX_INPUT_BYTES) {
      return yield* new TerminalCompletionError({ message: "Generator request is too large" });
    }

    const slotKey =
      request.cacheKey === undefined ? `request:${encoded}` : `key:${request.cacheKey}`;

    const terminal = yield* terminals.completionContext(request.terminalId);

    const result = yield* runOwnedCommand(
      (signal) => runRequest(request, terminal, slotKey, signal),
      failed
    );

    return result instanceof TerminalCompletionError ? yield* result : result;
  });

  return { generate };
};
