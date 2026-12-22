import { Option, Predicate, Schema } from "effect";
import { getCurrentInsertedDirectory, sortFilesAlphabetically } from "./figGenerators.ts";
import type {
  FigExecuteCommandFunction,
  FigExecuteCommandInput,
  FigGenerator,
  FigGeneratorContext,
  FigQueryTerm,
  FigScript,
  FigSubcommand,
  FigSuggestion,
  FigTemplate,
  FigTemplateString,
  FigTemplateSuggestion,
} from "./figTypes.ts";
import type { RawCandidate } from "./rank.ts";
import { type ActiveArgTarget, normalizeArray, normalizeNames } from "./resolver.ts";
import {
  formatShellInsertValue,
  hasUnsafeControlChar,
  resolveRawPrefixSlice,
} from "./shellQuote.ts";
import type {
  CompletionContext,
  GeneratorRequest,
  QuoteKind,
  RunGenerator,
  SuggestionKind,
} from "./types.ts";

/** Matches the Daemon's `PER_TERMINAL = 2` generator concurrency cap. */
export const MAX_CONCURRENT_GENERATORS = 2;

const MAX_TOO_MANY_RETRIES = 3;

const RETRY_BASE_DELAY_MS = 25;

const TOO_MANY_GENERATORS_RE = /too many/i;

const ErrorWithMessage = Schema.Struct({ message: Schema.String });

const decodeErrorMessage = Schema.decodeUnknownOption(
  Schema.Union([Schema.String, ErrorWithMessage])
);

const isTooManyMessage = (parsed: string | { readonly message: string } | undefined): boolean => {
  if (parsed === undefined) return false;

  const text = Predicate.isString(parsed) ? parsed : parsed.message;

  return TOO_MANY_GENERATORS_RE.test(text);
};

const waitWithSignal = (ms: number, signal?: AbortSignal): Promise<boolean> => {
  if (signal?.aborted) return Promise.resolve(false);

  return new Promise<boolean>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };

    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);

    signal?.addEventListener("abort", onAbort, { once: true });
  });
};

class ConcurrencyLimiter {
  private active = 0;
  private readonly queue: Array<() => void> = [];

  constructor(private readonly limit: number) {}

  async acquire(signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) return false;

    if (this.active < this.limit) {
      this.active += 1;

      return true;
    }

    return new Promise<boolean>((resolve) => {
      const onAbort = () => {
        const idx = this.queue.indexOf(grant);

        if (idx >= 0) this.queue.splice(idx, 1);

        resolve(false);
      };

      const grant = () => {
        signal?.removeEventListener("abort", onAbort);

        if (signal?.aborted) {
          this.release();
          resolve(false);

          return;
        }

        resolve(true);
      };

      signal?.addEventListener("abort", onAbort, { once: true });
      this.queue.push(grant);
    });
  }

  release(): void {
    const next = this.queue.shift();

    if (next !== undefined) {
      next();

      return;
    }

    this.active = Math.max(0, this.active - 1);
  }
}

/**
 * Wrap a `RunGenerator` callback so in-flight calls stay within the Daemon's
 * per-Terminal concurrency limit and transient "too many" rejections retry.
 */
export const createGuardedRunGenerator = (
  runGenerator: RunGenerator,
  signal?: AbortSignal,
  concurrency: number = MAX_CONCURRENT_GENERATORS,
  wait: (ms: number, signal?: AbortSignal) => Promise<boolean> = waitWithSignal
): RunGenerator => {
  const limiter = new ConcurrencyLimiter(Math.max(1, concurrency));

  return async (request) => {
    for (let attempt = 0; ; attempt += 1) {
      const acquired = await limiter.acquire(signal);

      if (!acquired) throw new Error("Completion aborted");

      try {
        return await runGenerator(request);
      } catch (error) {
        const decoded = decodeErrorMessage(error);

        const retryable =
          error instanceof Error
            ? TOO_MANY_GENERATORS_RE.test(error.message)
            : Option.isSome(decoded) && isTooManyMessage(decoded.value);

        if (!retryable || attempt >= MAX_TOO_MANY_RETRIES) {
          throw error;
        }
      } finally {
        limiter.release();
      }

      const waited = await wait(RETRY_BASE_DELAY_MS * 2 ** attempt, signal);

      if (!waited) throw new Error("Completion aborted");
    }
  };
};

interface MutableGeneratorRequest {
  terminalId?: string;
  cwd: string;
  script: ReadonlyArray<string> | string;
  timeoutMs?: number;
  cacheKey?: string;
}

const buildRequest = (
  cwd: string,
  script: ReadonlyArray<string> | string,
  terminalId: string | undefined,
  timeoutMs: number | undefined,
  cacheKey: string | undefined
): GeneratorRequest => {
  const req: MutableGeneratorRequest = { cwd, script };

  if (terminalId !== undefined) req.terminalId = terminalId;

  if (timeoutMs !== undefined) req.timeoutMs = timeoutMs;

  if (cacheKey !== undefined) req.cacheKey = cacheKey;

  return req;
};

/** Build a Fig `executeCommand` adapter wired to Polaris's `runGenerator` RPC callback. */
export const createExecuteCommand = (
  ctx: CompletionContext,
  runGenerator: RunGenerator
): FigExecuteCommandFunction => {
  return async (input: FigExecuteCommandInput) => {
    const request = buildRequest(
      input.cwd ?? ctx.cwd,
      [input.command, ...input.args],
      ctx.terminalId,
      input.timeout,
      undefined
    );

    const result = await runGenerator(request);

    return {
      stdout: result.stdout,
      stderr: "",
      status: result.exitCode,
    };
  };
};

const isExecuteCommandInput = (
  value: string | ReadonlyArray<string> | FigExecuteCommandInput
): value is FigExecuteCommandInput => !Predicate.isString(value) && !Array.isArray(value);

const resolveScriptRequest = (
  script: FigScript,
  tokens: ReadonlyArray<string>,
  generator: FigGenerator,
  ctx: CompletionContext
): GeneratorRequest | null => {
  const evaluated = Predicate.isFunction(script) ? script(tokens) : script;
  const cacheKey = generator.cache?.cacheKey;

  if (Predicate.isString(evaluated)) {
    if (evaluated.trim().length === 0) return null;

    return buildRequest(ctx.cwd, evaluated, ctx.terminalId, generator.scriptTimeout, cacheKey);
  }

  if (Array.isArray(evaluated)) {
    if (evaluated.length === 0) return null;

    return buildRequest(ctx.cwd, evaluated, ctx.terminalId, generator.scriptTimeout, cacheKey);
  }

  if (isExecuteCommandInput(evaluated)) {
    return buildRequest(
      evaluated.cwd ?? ctx.cwd,
      [evaluated.command, ...evaluated.args],
      ctx.terminalId,
      evaluated.timeout ?? generator.scriptTimeout,
      cacheKey
    );
  }

  return null;
};

interface QuerySlice {
  readonly query: string;
  readonly replaceStart: number;
  readonly replaceEnd: number;
  readonly activeQuote: QuoteKind;
}

interface MutableRawSliceInput {
  rawPrefix: string;
  rawSuffix?: string;
  tokenStart: number;
  tokenEnd: number;
  decodedPrefixLength: number;
  initialQuote?: QuoteKind;
  preserveQuotes: boolean;
}

const buildQuerySlice = (
  target: ActiveArgTarget,
  nextQuery: string,
  preserveQuotes: boolean
): QuerySlice => {
  const decodedPrefixLength = Math.max(0, target.query.length - nextQuery.length);

  const sliceInput: MutableRawSliceInput = {
    rawPrefix: target.rawPrefix ?? target.query,
    tokenStart: target.replaceStart,
    tokenEnd: target.replaceEnd,
    decodedPrefixLength,
    preserveQuotes,
  };

  if (target.rawSuffix !== undefined) sliceInput.rawSuffix = target.rawSuffix;

  if (target.initialQuote !== undefined) sliceInput.initialQuote = target.initialQuote;

  const resolved = resolveRawPrefixSlice(sliceInput);

  return {
    query: nextQuery,
    replaceStart: resolved.replaceStart,
    replaceEnd: resolved.replaceEnd,
    activeQuote: resolved.activeQuote,
  };
};

const applyQueryTerm = (
  target: ActiveArgTarget,
  getQueryTerm: FigQueryTerm | undefined
): QuerySlice => {
  if (getQueryTerm === undefined) return buildQuerySlice(target, target.query, true);

  const nextQuery = Predicate.isString(getQueryTerm)
    ? (() => {
        const idx = target.query.lastIndexOf(getQueryTerm);

        return idx >= 0 ? target.query.slice(idx + getQueryTerm.length) : target.query;
      })()
    : getQueryTerm(target.query);

  return buildQuerySlice(target, nextQuery, true);
};

interface MutableRawCandidate {
  name: string;
  displayName: string;
  insertValue: string;
  kind: SuggestionKind;
  priority: number;
  replaceStart: number;
  replaceEnd: number;
  query: string;
  filterStrategy: ActiveArgTarget["filterStrategy"];
  description?: string;
  hidden?: boolean;
  isDangerous?: boolean;
  deprecated?: boolean;
}

const buildCandidate = (
  item: FigSuggestion,
  name: string,
  kind: SuggestionKind,
  target: ActiveArgTarget,
  slice: QuerySlice,
  escapeInsert: boolean
): RawCandidate | null => {
  const rawInsert = item.insertValue ?? name;
  let insertValue = rawInsert;

  if (escapeInsert) {
    if (hasUnsafeControlChar(name)) return null;

    const escaped = formatShellInsertValue(rawInsert, slice.activeQuote);

    if (escaped === null) return null;

    insertValue = escaped;
  }

  const candidate: MutableRawCandidate = {
    name,
    displayName: item.displayName ?? name,
    insertValue,
    kind,
    priority: item.priority ?? 50,
    replaceStart: slice.replaceStart,
    replaceEnd: slice.replaceEnd,
    query: slice.query,
    filterStrategy: target.filterStrategy,
  };

  if (item.description !== undefined) candidate.description = item.description;

  if (item.hidden) candidate.hidden = true;

  if (item.isDangerous ?? target.arg.isDangerous) candidate.isDangerous = true;

  if (item.deprecated) candidate.deprecated = true;

  return candidate;
};

const toRawCandidates = (
  suggestions: ReadonlyArray<FigSuggestion | null | undefined>,
  target: ActiveArgTarget,
  slice: QuerySlice,
  fallbackKind: SuggestionKind,
  escapeInsert: boolean
): Array<RawCandidate> => {
  const out: Array<RawCandidate> = [];

  for (const item of suggestions) {
    if (item === null || item === undefined) continue;

    const kind: SuggestionKind =
      item.type === undefined || item.type === "mixin" ? fallbackKind : item.type;

    for (const name of normalizeNames(item.name)) {
      const candidate = buildCandidate(item, name, kind, target, slice, escapeInsert);

      if (candidate !== null) out.push(candidate);
    }
  }

  return out;
};

interface MutableGeneratorContext {
  currentWorkingDirectory: string;
  environmentVariables: Readonly<Record<string, string>>;
  currentProcess: string;
  sshPrefix: string;
  searchTerm: string;
  isDangerous?: boolean;
}

const createGeneratorContext = (
  ctx: CompletionContext,
  target: ActiveArgTarget
): FigGeneratorContext => {
  const genCtx: MutableGeneratorContext = {
    currentWorkingDirectory: ctx.cwd,
    environmentVariables: ctx.env ?? {},
    currentProcess: ctx.currentProcess ?? "",
    sshPrefix: "",
    searchTerm: target.query,
  };

  if (target.arg.isDangerous) genCtx.isDangerous = true;

  return genCtx;
};

const computePathSlice = (target: ActiveArgTarget): QuerySlice => {
  const slashIndex = target.query.lastIndexOf("/");
  const nextQuery = slashIndex < 0 ? target.query : target.query.slice(slashIndex + 1);

  return buildQuerySlice(target, nextQuery, true);
};

const templateEntryPriority = (name: string): number => {
  if (name === "../") return 40;

  if (name.startsWith(".")) return 45;

  return 50;
};

interface MutableTemplateEntry {
  name: string;
  insertValue: string;
  type: "file" | "folder";
  priority: number;
  context: { readonly templateType: "filepaths" | "folders" };
  isDangerous?: boolean;
}

const buildTemplateEntries = (
  sorted: ReadonlyArray<string>,
  wantFiles: boolean,
  isDangerous: boolean | undefined
): Array<FigTemplateSuggestion> => {
  const built: Array<FigTemplateSuggestion> = [];

  for (const name of sorted) {
    const isFolder = name.endsWith("/");

    if (!isFolder && !wantFiles) continue;

    const entry: MutableTemplateEntry = {
      name,
      insertValue: name,
      type: isFolder ? "folder" : "file",
      priority: templateEntryPriority(name),
      context: { templateType: isFolder ? "folders" : "filepaths" },
    };

    if (isDangerous) entry.isDangerous = true;

    built.push(entry);
  }

  return built;
};

const runFilepathTemplate = async (
  templates: ReadonlyArray<FigTemplateString>,
  target: ActiveArgTarget,
  ctx: CompletionContext,
  runGenerator: RunGenerator,
  filter?: (items: ReadonlyArray<FigTemplateSuggestion>) => ReadonlyArray<FigSuggestion>
): Promise<Array<RawCandidate>> => {
  const wantFiles = templates.includes("filepaths");
  const wantFolders = templates.includes("folders");

  if (!wantFiles && !wantFolders) return [];

  const targetDir = getCurrentInsertedDirectory(
    ctx.cwd,
    target.query,
    createGeneratorContext(ctx, target)
  );

  const slice = computePathSlice(target);

  try {
    const request = buildRequest(
      targetDir,
      ["ls", "-1ApL"],
      ctx.terminalId,
      undefined,
      `polaris:ls:${targetDir}`
    );

    const result = await runGenerator(request);
    const sorted = sortFilesAlphabetically(result.stdout.split("\n"), [".DS_Store"]);
    const built = buildTemplateEntries(sorted, wantFiles, target.arg.isDangerous);
    const finalSuggestions = filter !== undefined ? filter(built) : built;

    return toRawCandidates(finalSuggestions, target, slice, wantFiles ? "file" : "folder", true);
  } catch {
    return [];
  }
};

interface MutableHelpSuggestion {
  name: FigSubcommand["name"];
  type: "subcommand";
  description?: string;
  priority?: number;
}

const runHelpTemplate = (
  parentSubcommand: FigSubcommand | null,
  target: ActiveArgTarget
): Array<RawCandidate> => {
  if (parentSubcommand === null) return [];

  const slice: QuerySlice = {
    query: target.query,
    replaceStart: target.replaceStart,
    replaceEnd: target.replaceEnd,
    activeQuote: null,
  };

  const items: Array<FigSuggestion> = [];

  for (const sibling of parentSubcommand.subcommands ?? []) {
    const item: MutableHelpSuggestion = {
      name: sibling.name,
      type: "subcommand",
    };

    if (sibling.description !== undefined) item.description = sibling.description;

    if (sibling.priority !== undefined) item.priority = sibling.priority;

    items.push(item);
  }

  return toRawCandidates(items, target, slice, "subcommand", false);
};

const runTemplates = async (
  template: FigTemplate,
  target: ActiveArgTarget,
  parentSubcommand: FigSubcommand | null,
  ctx: CompletionContext,
  runGenerator: RunGenerator | undefined,
  filter?: (items: ReadonlyArray<FigTemplateSuggestion>) => ReadonlyArray<FigSuggestion>
): Promise<Array<RawCandidate>> => {
  const templates = normalizeArray(template);
  const results: Array<RawCandidate> = [];

  if (templates.includes("help")) {
    results.push(...runHelpTemplate(parentSubcommand, target));
  }

  if (
    runGenerator !== undefined &&
    (templates.includes("filepaths") || templates.includes("folders"))
  ) {
    results.push(...(await runFilepathTemplate(templates, target, ctx, runGenerator, filter)));
  }

  return results;
};

const runScriptGenerator = async (
  generator: FigGenerator,
  tokens: ReadonlyArray<string>,
  target: ActiveArgTarget,
  ctx: CompletionContext,
  runGenerator: RunGenerator
): Promise<Array<RawCandidate>> => {
  if (generator.script === undefined) return [];

  const request = resolveScriptRequest(generator.script, tokens, generator, ctx);

  if (request === null) return [];

  try {
    const result = await runGenerator(request);
    const slice = applyQueryTerm(target, generator.getQueryTerm);

    if (generator.postProcess !== undefined) {
      const processed = generator.postProcess(result.stdout, tokens);

      return toRawCandidates(processed, target, slice, "arg", true);
    }

    const delimiter = generator.splitOn ?? "\n";

    const items: Array<FigSuggestion> = result.stdout
      .split(delimiter)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .map((name) => ({ name }));

    return toRawCandidates(items, target, slice, "arg", true);
  } catch {
    return [];
  }
};

const runCustomGenerator = async (
  generator: FigGenerator,
  tokens: ReadonlyArray<string>,
  target: ActiveArgTarget,
  ctx: CompletionContext,
  executeCommand: FigExecuteCommandFunction
): Promise<Array<RawCandidate>> => {
  if (generator.custom === undefined) return [];

  try {
    const raw = await generator.custom(tokens, executeCommand, createGeneratorContext(ctx, target));
    const slice = applyQueryTerm(target, generator.getQueryTerm);

    return toRawCandidates(raw, target, slice, "arg", true);
  } catch {
    return [];
  }
};

const runOneGenerator = async (
  generator: FigGenerator,
  tokens: ReadonlyArray<string>,
  target: ActiveArgTarget,
  parentSubcommand: FigSubcommand | null,
  ctx: CompletionContext,
  runGenerator: RunGenerator | undefined,
  executeCommand: FigExecuteCommandFunction | null
): Promise<Array<RawCandidate>> => {
  if (ctx.signal?.aborted) return [];

  if (generator.template !== undefined) {
    return runTemplates(
      generator.template,
      target,
      parentSubcommand,
      ctx,
      runGenerator,
      generator.filterTemplateSuggestions
    );
  }

  if (generator.custom !== undefined && executeCommand !== null) {
    return runCustomGenerator(generator, tokens, target, ctx, executeCommand);
  }

  if (generator.script !== undefined && runGenerator !== undefined) {
    return runScriptGenerator(generator, tokens, target, ctx, runGenerator);
  }

  return [];
};

/** Run all active templates and generators for the resolved argument targets. */
export const runActiveGenerators = async (
  targets: ReadonlyArray<ActiveArgTarget>,
  tokens: ReadonlyArray<string>,
  parentSubcommand: FigSubcommand | null,
  ctx: CompletionContext,
  guardedRunGenerator?: RunGenerator
): Promise<ReadonlyArray<RawCandidate>> => {
  if (targets.length === 0 || ctx.signal?.aborted) return [];

  const runGenerator =
    guardedRunGenerator ??
    (ctx.runGenerator !== undefined
      ? createGuardedRunGenerator(ctx.runGenerator, ctx.signal)
      : undefined);

  const executeCommand =
    runGenerator !== undefined ? createExecuteCommand(ctx, runGenerator) : null;

  const jobs: Array<Promise<Array<RawCandidate>>> = [];

  for (const target of targets) {
    if (target.arg.template !== undefined) {
      jobs.push(runTemplates(target.arg.template, target, parentSubcommand, ctx, runGenerator));
    }

    for (const generator of normalizeArray(target.arg.generators)) {
      jobs.push(
        runOneGenerator(
          generator,
          tokens,
          target,
          parentSubcommand,
          ctx,
          runGenerator,
          executeCommand
        )
      );
    }
  }

  const settled = await Promise.all(jobs);

  return settled.flat();
};
