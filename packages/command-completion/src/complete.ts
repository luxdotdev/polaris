import {
  createExecuteCommand,
  createGuardedRunGenerator,
  runActiveGenerators,
} from "./generators.ts";
import { rankSuggestions } from "./rank.ts";
import { defaultRegistry } from "./registry.ts";
import { resolveSpecAsync, resolveSpecSync } from "./resolver.ts";
import { isSafeInBackticks } from "./shellQuote.ts";
import { tokenize } from "./tokenizer.ts";
import type { CompletionContext, Suggestion, SyncCompletionContext } from "./types.ts";

/**
 * Synchronous fast path returning spec-only matches (subcommands, options, static args)
 * from already-loaded specs. Never invokes Host generators or dynamic imports.
 */
export const completeSync = (
  line: string,
  cursor: number = line.length,
  ctx: SyncCompletionContext = {}
): ReadonlyArray<Suggestion> => {
  const tokenized = tokenize(line, cursor);

  if (tokenized.command === null || tokenized.atCommandPosition || tokenized.atRedirectOperand) {
    return [];
  }

  const registry = ctx.registry ?? defaultRegistry;
  const spec = ctx.spec ?? registry.getCached(tokenized.command);

  if (spec === null) return [];

  const resolved = resolveSpecSync(spec, tokenized, registry);

  return rankSuggestions(resolved.staticCandidates, ctx.maxSuggestions);
};

/**
 * Full async Command Completion: lazily loads the active command's Fig spec,
 * resolves nested subcommands/options/args, runs Host generators and filepath
 * templates through `ctx.runGenerator`, and returns fuzzy-prefix ranked suggestions.
 */
export const complete = async (
  line: string,
  cursor: number,
  ctx: CompletionContext
): Promise<ReadonlyArray<Suggestion>> => {
  if (ctx.signal?.aborted) return [];

  const tokenized = tokenize(line, cursor);

  if (tokenized.command === null || tokenized.atCommandPosition || tokenized.atRedirectOperand) {
    return [];
  }

  const registry = ctx.registry ?? defaultRegistry;
  const spec = await registry.load(tokenized.command);

  if (spec === null || ctx.signal?.aborted) return [];

  const guardedRunGenerator =
    ctx.runGenerator !== undefined
      ? createGuardedRunGenerator(ctx.runGenerator, ctx.signal)
      : undefined;

  const executeCommand =
    guardedRunGenerator !== undefined ? createExecuteCommand(ctx, guardedRunGenerator) : null;

  const resolved = await resolveSpecAsync(spec, tokenized, registry, executeCommand);

  if (ctx.signal?.aborted) return [];

  const dynamicCandidates = await runActiveGenerators(
    resolved.activeArgs,
    resolved.tokens,
    resolved.parentSubcommand,
    ctx,
    guardedRunGenerator
  );

  if (ctx.signal?.aborted) return [];

  const insertable = tokenized.inBackticks
    ? dynamicCandidates.filter((candidate) => isSafeInBackticks(candidate.insertValue))
    : dynamicCandidates;

  return rankSuggestions([...resolved.staticCandidates, ...insertable], ctx.maxSuggestions);
};
