import { TerminalCompletionError, type TerminalCompletionGenerate } from "@polaris/protocol";
import { Effect } from "effect";
import { isWithin, resolveHostPath } from "../../files/fs.ts";
import { runOwnedCommand } from "../../platform/reaper/command.ts";
import type { ReadModel } from "../../store/model.ts";
import { terminalEnvironmentForCommand } from "../environment.ts";
import type { TerminalEnvironment, Terminals } from "../Terminals.ts";
import {
  commandEnvironment,
  type Output,
  type Request,
  type Result as GeneratorResult,
  runGenerator,
} from "./command.ts";
import { DirectoryLookups, invalidDirectory, resolveGeneratorDirectory } from "./directories.ts";
import { abortError, failed, timedOut } from "./errors.ts";
import { namedPaths } from "./namedPaths.ts";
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

type Terminal = Effect.Success<ReturnType<Terminals["Service"]["completionContext"]>>;

type Context = Terminal & { readonly reviewModel: ReadModel | undefined };

interface Options {
  readonly resolveDirectory?: typeof resolveGeneratorDirectory;
  readonly now?: () => number;
}

const cacheKey = (request: Request, cwd: string, mode: TerminalEnvironment, canonical: boolean) =>
  JSON.stringify([request.terminalId, cwd, request.script, mode, canonical]);

/** One coordinator per Daemon: only an in-flight request sets a deadline. */
export const terminalCompletion = (
  terminals: Pick<Terminals["Service"], "completionContext">,
  model: Effect.Effect<ReadModel>,
  { resolveDirectory = resolveGeneratorDirectory, now = () => performance.now() }: Options = {}
) => {
  const requests = new GeneratorRequests<GeneratorResult>();
  const lookups = new DirectoryLookups();
  const cache = new GeneratorCache(now);
  const latest = new Map<string, AbortController>();

  const prepare = async (
    terminal: Context,
    path: string,
    script: Request["script"],
    signal: AbortSignal
  ) => {
    const cwd = await resolveDirectory(terminal.cwd, path, signal);

    if (cwd instanceof TerminalCompletionError) return cwd;
    signal.throwIfAborted();

    if (terminal.reviewModel === undefined) return { cwd, environment: terminal.environment };
    const named = namedPaths(script, cwd, commandEnvironment("user"));

    const environment =
      named === null
        ? "repository"
        : await terminalEnvironmentForCommand(terminal.reviewModel, cwd, named, signal);

    return { cwd, environment };
  };

  const run = async (
    request: Request,
    terminal: Context,
    slotKey: string,
    signal: AbortSignal
  ): Promise<Response | TerminalCompletionError> => {
    const requestedCwd = resolveHostPath(request.cwd);

    if (!isWithin(terminal.cwd, requestedCwd)) return invalidDirectory();

    // A fixed policy can use the cache without touching the filesystem.
    const fastKey = terminal.reviewModel
      ? undefined
      : cacheKey(request, requestedCwd, terminal.environment, false);

    const fastHit = fastKey === undefined ? undefined : cache.get(fastKey);

    if (fastHit !== undefined) return { ...fastHit, cached: true };

    const prepared = await lookups.run(
      request.terminalId,
      () => prepare(terminal, requestedCwd, request.script, signal),
      signal
    );

    if (prepared instanceof TerminalCompletionError) return prepared;
    const { cwd, environment } = prepared;
    const key = fastKey ?? cacheKey(request, cwd, environment, true);
    const cached = fastKey === undefined ? cache.get(key) : undefined;

    if (cached !== undefined) return { ...cached, cached: true };

    const output = await requests.run(
      request.terminalId,
      slotKey,
      (active) => runGenerator(request.script, cwd, environment, active),
      signal,
      terminal.ended
    );

    if (output instanceof TerminalCompletionError) return output;

    if (output.exitCode === 0) cache.put(key, output);

    return { ...output, cached: false };
  };

  const runRequest = async (
    request: Request,
    terminal: Context,
    slotKey: string,
    rpc: AbortSignal
  ) => {
    const key = JSON.stringify([request.terminalId, slotKey]);
    const controller = new AbortController();
    latest.get(key)?.abort();
    latest.set(key, controller);
    const signal = AbortSignal.any([controller.signal, rpc, terminal.ended]);

    const onDeadline = () => controller.abort(timedOut());
    const timer = setTimeout(onDeadline, Math.min(request.timeoutMs ?? 1_000, 5_000));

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
    const current = terminal.environment === "user" ? yield* model : undefined;
    const reviewModel = current?.reviewCheckouts.size ? current : undefined;

    const result = yield* runOwnedCommand(
      (signal) => runRequest(request, { ...terminal, reviewModel }, slotKey, signal),
      failed
    );

    return result instanceof TerminalCompletionError ? yield* result : result;
  });

  return { generate };
};
