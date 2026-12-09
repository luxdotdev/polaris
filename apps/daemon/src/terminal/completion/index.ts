import { realpath, stat } from "node:fs/promises";
import {
  NotFound,
  TerminalCompletionError,
  type TerminalCompletionGenerate,
  type TerminalId,
} from "@polaris/protocol";
import { Effect, Result } from "effect";
import { resolveHostPath } from "../../files/fs.ts";
import { runOwnedCommand } from "../../platform/reaper/command.ts";
import type { EventStore } from "../../store/EventStore.ts";
import { terminalEnvironment } from "../environment.ts";
import type { Terminals } from "../Terminals.ts";
import { interrupted, type Output, type Request, runGenerator } from "./command.ts";
import { failed, GeneratorRequests } from "./requests.ts";

type Response = typeof TerminalCompletionGenerate.successSchema.Type;

const MAX_INPUT_BYTES = 64 * 1024;

const CACHE_TTL_MS = 2_000;

const CACHE_ENTRIES = 32;

class GeneratorCache {
  private readonly entries = new Map<string, { output: Output; expires: number }>();

  get(key: string) {
    const entry = this.entries.get(key);

    if (entry === undefined) return undefined;
    this.entries.delete(key);

    if (entry.expires <= performance.now()) return undefined;
    this.entries.set(key, entry);

    return entry.output;
  }

  put(key: string, output: Output) {
    this.entries.set(key, { output, expires: performance.now() + CACHE_TTL_MS });
    const oldest = this.entries.keys().next();

    if (this.entries.size > CACHE_ENTRIES && !oldest.done) this.entries.delete(oldest.value);
  }
}

const directory = Effect.fnUntraced(function* (path: string) {
  const cwd = resolveHostPath(path);

  return yield* Effect.tryPromise({
    try: async () => {
      const target = await realpath(cwd);

      if (!(await stat(target)).isDirectory()) throw new Error("Not a directory");

      return target;
    },
    catch: () =>
      new TerminalCompletionError({
        message: `Generator cwd is not an existing directory: ${cwd}`,
      }),
  });
});

/** One coordinator per Daemon: only an in-flight request sets a deadline. */
export const terminalCompletion = (
  terminals: Terminals["Service"],
  store: EventStore["Service"]
) => {
  const requests = new GeneratorRequests<Response | TerminalCompletionError | NotFound>();
  const cache = new GeneratorCache();

  const prepare = Effect.fnUntraced(function* (request: Request) {
    const cwd = yield* directory(request.cwd);
    const originalMode = yield* terminals.completionEnvironment(request.terminalId);
    const model = yield* store.model;
    const mode = originalMode === "repository" ? originalMode : terminalEnvironment(model, cwd);

    return { cwd, mode };
  });

  const run = async (request: Request, signal: AbortSignal) => {
    const prepared = await Effect.runPromise(Effect.result(prepare(request)), { signal });

    if (Result.isFailure(prepared)) return prepared.failure;

    if (signal.aborted) return interrupted();
    const { cwd, mode } = prepared.success;
    const key = JSON.stringify([request.terminalId, cwd, request.script, mode]);
    const cached = cache.get(key);

    if (cached !== undefined) return { ...cached, cached: true };
    const output = await runGenerator(request, cwd, mode, signal);

    if (signal.aborted) return interrupted();

    if (output instanceof TerminalCompletionError) return output;

    if (output.exitCode === 0) cache.put(key, output);

    return { ...output, cached: false };
  };

  const generate = Effect.fn("TerminalCompletion.generate")(function* (request: Request) {
    const encoded = JSON.stringify([request.cwd, request.script, request.cacheKey]);

    if (Buffer.byteLength(encoded) > MAX_INPUT_BYTES) {
      return yield* new TerminalCompletionError({ message: "Generator request is too large" });
    }

    const slotKey =
      request.cacheKey === undefined ? `request:${encoded}` : `key:${request.cacheKey}`;

    const result = yield* runOwnedCommand(
      (signal) =>
        requests.run(request.terminalId, slotKey, (active) => run(request, active), signal),
      failed
    );

    return result instanceof TerminalCompletionError || result instanceof NotFound
      ? yield* result
      : result;
  });

  return { generate, close: (id: TerminalId) => requests.close(id) };
};
