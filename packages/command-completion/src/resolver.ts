import { Predicate } from "effect";
import type {
  FigArg,
  FigExecuteCommandFunction,
  FigFilterStrategy,
  FigLoadSpec,
  FigOption,
  FigSpecLocation,
  FigSubcommand,
} from "./figTypes.ts";
import type { RawCandidate } from "./rank.ts";
import {
  type ActiveArgTarget,
  availableOptions,
  type CandidateScope,
  isReadonlyArray,
  normalizeArray,
  normalizeNames,
  optionCanRepeat,
  optionRequiresSeparator,
  pushArgCandidates,
  pushFigSuggestion,
  pushOptionCandidates,
  pushSubcommandCandidates,
} from "./resolverCandidates.ts";
import { scanRawToken } from "./shellQuote.ts";
import type { SpecRegistry, TokenizedCommand } from "./types.ts";

export { type ActiveArgTarget, normalizeArray, normalizeNames } from "./resolverCandidates.ts";

export interface ResolutionState {
  readonly subcommand: FigSubcommand;
  readonly parentSubcommand: FigSubcommand | null;
  readonly activeArgs: ReadonlyArray<ActiveArgTarget>;
  readonly staticCandidates: ReadonlyArray<RawCandidate>;
  readonly tokens: ReadonlyArray<string>;
}

const getSeparators = (subcommand: FigSubcommand): ReadonlyArray<string> => {
  const configured = normalizeArray(subcommand.parserDirectives?.optionArgSeparators);

  return configured.length > 0 ? configured : ["="];
};

const findOptionByName = (options: ReadonlyArray<FigOption>, flag: string): FigOption | undefined =>
  options.find((opt) => normalizeNames(opt.name).includes(flag));

const findSubcommandByName = (
  subcommand: FigSubcommand,
  token: string
): FigSubcommand | undefined =>
  subcommand.subcommands?.find((child) => normalizeNames(child.name).includes(token));

interface SplitOptionToken {
  readonly option: FigOption;
  readonly flag: string;
  readonly separator: string;
  readonly value: string;
  readonly valueOffset: number;
}

const matchOptionWithSeparator = (
  token: string,
  options: ReadonlyArray<FigOption>,
  separators: ReadonlyArray<string>
): SplitOptionToken | null => {
  for (const sep of separators) {
    const idx = token.indexOf(sep);

    if (idx <= 0) continue;

    const flag = token.slice(0, idx);
    const option = findOptionByName(options, flag);

    if (option === undefined) continue;

    return {
      option,
      flag,
      separator: sep,
      value: token.slice(idx + sep.length),
      valueOffset: idx + sep.length,
    };
  }

  return null;
};

const recordOptionUse = (used: Map<FigOption, number>, option: FigOption): void => {
  used.set(option, (used.get(option) ?? 0) + 1);
};

interface PendingOption {
  readonly option: FigOption;
  argIndex: number;
  consumed: number;
}

interface WalkContext {
  subcommand: FigSubcommand;
  parentSubcommand: FigSubcommand | null;
  persistentOptions: Array<FigOption>;
  usedOptions: Map<FigOption, number>;
  positionalArgIndex: number;
  pendingOption: PendingOption | null;
  afterDoubleDash: boolean;
  hasSeenPositionalArg: boolean;
  commandTokenOffset: number;
}

const createWalkContext = (root: FigSubcommand, commandTokenOffset = 0): WalkContext => ({
  subcommand: root,
  parentSubcommand: null,
  persistentOptions: [],
  usedOptions: new Map(),
  positionalArgIndex: 0,
  pendingOption: null,
  afterDoubleDash: false,
  hasSeenPositionalArg: false,
  commandTokenOffset,
});

const collectPersistent = (
  existing: ReadonlyArray<FigOption>,
  subcommand: FigSubcommand
): Array<FigOption> => {
  const added = (subcommand.options ?? []).filter((opt) => opt.isPersistent === true);

  return added.length > 0 ? [...existing, ...added] : [...existing];
};

const retainPersistentUses = (
  used: ReadonlyMap<FigOption, number>,
  persistent: ReadonlyArray<FigOption>
): Map<FigOption, number> => {
  const persistentSet = new Set(persistent);
  const retained = new Map<FigOption, number>();

  for (const [opt, count] of used) {
    if (persistentSet.has(opt)) retained.set(opt, count);
  }

  return retained;
};

const commandBasename = (rawCommand: string): string => {
  const slash = rawCommand.lastIndexOf("/");

  return slash >= 0 ? rawCommand.slice(slash + 1) : rawCommand;
};

const argDelegates = (arg: FigArg | undefined): boolean =>
  arg !== undefined && (arg.isCommand === true || arg.loadSpec !== undefined);

const findOptionalDelegatedArg = (
  subArgs: ReadonlyArray<FigArg>,
  startIndex: number
): FigArg | null => {
  for (let i = startIndex; i < subArgs.length; i++) {
    const arg = subArgs[i];

    if (arg === undefined) break;

    if (argDelegates(arg)) return arg;

    if (arg.isOptional !== true) break;
  }

  return null;
};

const canOptionBreakPending = (ctx: WalkContext): boolean => {
  if (ctx.pendingOption === null) return true;

  const pendingArg = normalizeArray(ctx.pendingOption.option.args)[ctx.pendingOption.argIndex];

  if (pendingArg === undefined) return true;

  return (
    pendingArg.isOptional === true ||
    (pendingArg.isVariadic === true && pendingArg.optionsCanBreakVariadicArg !== false)
  );
};

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

const mergeLoadedSpec = (base: FigSubcommand, loaded: FigSubcommand): FigSubcommand => {
  const merged: Mutable<FigSubcommand> = { ...base, ...loaded, name: base.name };
  const subcommands = loaded.subcommands ?? base.subcommands;
  const options = loaded.options ?? base.options;
  const args = loaded.args ?? base.args;
  const parserDirectives = loaded.parserDirectives ?? base.parserDirectives;
  const additionalSuggestions = loaded.additionalSuggestions ?? base.additionalSuggestions;

  if (base.description !== undefined) merged.description = base.description;

  if (subcommands !== undefined) merged.subcommands = subcommands;

  if (options !== undefined) merged.options = options;

  if (args !== undefined) merged.args = args;

  if (parserDirectives !== undefined) merged.parserDirectives = parserDirectives;

  if (additionalSuggestions !== undefined) merged.additionalSuggestions = additionalSuggestions;

  return merged;
};

const consumeShortOptionChain = (
  token: string,
  options: ReadonlyArray<FigOption>,
  ctx: WalkContext
): boolean => {
  if (ctx.subcommand.parserDirectives?.flagsArePosixNoncompliant) return false;

  if (!token.startsWith("-") || token.startsWith("--") || token.length <= 2) return false;

  const matched: Array<FigOption> = [];
  let hasAttachedArg = false;

  for (let i = 1; i < token.length; i++) {
    const opt = findOptionByName(options, `-${token[i]}`);

    if (opt === undefined) return false;

    matched.push(opt);

    if (normalizeArray(opt.args).length > 0) {
      hasAttachedArg = i < token.length - 1;
      break;
    }
  }

  for (const opt of matched) recordOptionUse(ctx.usedOptions, opt);

  const last = matched[matched.length - 1];

  if (last !== undefined && !hasAttachedArg && normalizeArray(last.args).length > 0) {
    ctx.pendingOption = { option: last, argIndex: 0, consumed: 0 };
  }

  return true;
};

const consumeSeparatorOption = (
  withSep: SplitOptionToken,
  index: number,
  ctx: WalkContext
): StepResult | null => {
  if (!optionCanRepeat(withSep.option, ctx.usedOptions) && withSep.option.isRepeatable === false) {
    return null;
  }

  recordOptionUse(ctx.usedOptions, withSep.option);
  const args = normalizeArray(withSep.option.args);
  const firstArg = args[0];

  if (firstArg !== undefined && argDelegates(firstArg)) {
    return { kind: "delegateArg", arg: firstArg, token: withSep.value, tokenIndex: index };
  }

  if (args.length > 1) ctx.pendingOption = { option: withSep.option, argIndex: 1, consumed: 0 };

  return { kind: "done" };
};

const consumeOptionToken = (token: string, index: number, ctx: WalkContext): StepResult | null => {
  const options = availableOptions(ctx.subcommand, ctx.persistentOptions);
  const separators = getSeparators(ctx.subcommand);
  const withSep = matchOptionWithSeparator(token, options, separators);

  if (withSep !== null) return consumeSeparatorOption(withSep, index, ctx);

  const exact = findOptionByName(options, token);

  if (exact !== undefined) {
    if (!optionCanRepeat(exact, ctx.usedOptions) && exact.isRepeatable === false) return null;

    recordOptionUse(ctx.usedOptions, exact);
    const args = normalizeArray(exact.args);

    if (args.length > 0 && optionRequiresSeparator(exact) === null) {
      ctx.pendingOption = { option: exact, argIndex: 0, consumed: 0 };
    }

    return { kind: "done" };
  }

  return consumeShortOptionChain(token, options, ctx) ? { kind: "done" } : null;
};

const consumePendingOptionArg = (
  token: string,
  index: number,
  ctx: WalkContext
): StepResult | null => {
  if (ctx.pendingOption === null) return null;

  const args = normalizeArray(ctx.pendingOption.option.args);
  const currentArg = args[ctx.pendingOption.argIndex];

  if (currentArg === undefined) {
    ctx.pendingOption = null;

    return null;
  }

  const looksLikeOption = !ctx.afterDoubleDash && token.startsWith("-") && token !== "-";

  if (looksLikeOption && canOptionBreakPending(ctx)) {
    ctx.pendingOption = null;

    return null;
  }

  if (currentArg.isVariadic) {
    ctx.pendingOption.consumed += 1;
  } else {
    ctx.pendingOption.argIndex += 1;
    ctx.pendingOption.consumed = 0;

    if (ctx.pendingOption.argIndex >= args.length) ctx.pendingOption = null;
  }

  if (currentArg !== undefined && argDelegates(currentArg)) {
    return { kind: "delegateArg", arg: currentArg, token, tokenIndex: index };
  }

  return { kind: "done" };
};

const resolveSeparatorOptionAtCursor = (
  ctx: WalkContext,
  tokenized: TokenizedCommand,
  strategy: FigFilterStrategy
): ResolutionState | null => {
  if (ctx.afterDoubleDash || !canOptionBreakPending(ctx)) return null;

  const current = tokenized.currentToken;
  const options = availableOptions(ctx.subcommand, ctx.persistentOptions);
  const withSep = matchOptionWithSeparator(current.value, options, getSeparators(ctx.subcommand));

  if (withSep === null || !optionCanRepeat(withSep.option, ctx.usedOptions)) return null;

  const firstArg = normalizeArray(withSep.option.args)[0];

  if (firstArg === undefined) return null;

  const scanned = scanRawToken(current.raw);
  const sepLastIdx = withSep.valueOffset - 1;
  const rawValueOffset = scanned.charRawEnd[sepLastIdx] ?? withSep.valueOffset;
  const initialQuote = scanned.quoteAfterChar[sepLastIdx] ?? null;

  const staticCandidates: Array<RawCandidate> = [];
  const activeArgs: Array<ActiveArgTarget> = [];

  const scope: Mutable<CandidateScope> = {
    query: withSep.value,
    replaceStart: current.start + rawValueOffset,
    replaceEnd: current.end,
    filterStrategy: firstArg.filterStrategy ?? strategy,
    rawPrefix: current.raw.slice(rawValueOffset),
    initialQuote,
  };

  if (current.rawSuffix !== undefined) scope.rawSuffix = current.rawSuffix;

  pushArgCandidates(staticCandidates, activeArgs, firstArg, scope);

  return {
    subcommand: ctx.subcommand,
    parentSubcommand: ctx.parentSubcommand,
    activeArgs,
    staticCandidates,
    tokens: tokenized.tokens.slice(ctx.commandTokenOffset),
  };
};

const collectNormalCursorCandidates = (
  ctx: WalkContext,
  scope: CandidateScope,
  staticCandidates: Array<RawCandidate>,
  activeArgs: Array<ActiveArgTarget>
): void => {
  if (!ctx.hasSeenPositionalArg && !ctx.afterDoubleDash) {
    pushSubcommandCandidates(staticCandidates, ctx.subcommand, scope);

    for (const extra of ctx.subcommand.additionalSuggestions ?? []) {
      pushFigSuggestion(staticCandidates, extra, "special", scope);
    }
  }

  const allowOptions =
    !ctx.afterDoubleDash &&
    !(ctx.hasSeenPositionalArg && ctx.subcommand.parserDirectives?.optionsMustPrecedeArguments);

  if (allowOptions) {
    pushOptionCandidates(
      staticCandidates,
      ctx.subcommand,
      ctx.persistentOptions,
      ctx.usedOptions,
      scope
    );
  }

  const positional = normalizeArray(ctx.subcommand.args)[ctx.positionalArgIndex];

  if (positional !== undefined) {
    pushArgCandidates(staticCandidates, activeArgs, positional, scope);
  }
};

const finalizeCursor = (ctx: WalkContext, tokenized: TokenizedCommand): ResolutionState => {
  const strategy = ctx.subcommand.filterStrategy ?? "default";
  const sepState = resolveSeparatorOptionAtCursor(ctx, tokenized, strategy);

  if (sepState !== null) return sepState;

  const current = tokenized.currentToken;

  const scope: Mutable<CandidateScope> = {
    query: current.value,
    replaceStart: current.start,
    replaceEnd: current.end,
    filterStrategy: strategy,
    rawPrefix: current.raw,
    initialQuote: null,
  };

  if (current.rawSuffix !== undefined) scope.rawSuffix = current.rawSuffix;

  const staticCandidates: Array<RawCandidate> = [];
  const activeArgs: Array<ActiveArgTarget> = [];
  let blockNormalCandidates = false;
  let allowOptionsBreak = false;

  if (ctx.pendingOption !== null) {
    const pendingArg = normalizeArray(ctx.pendingOption.option.args)[ctx.pendingOption.argIndex];

    if (pendingArg !== undefined) {
      pushArgCandidates(staticCandidates, activeArgs, pendingArg, scope);
      blockNormalCandidates = pendingArg.isOptional !== true;

      if (
        blockNormalCandidates &&
        pendingArg.isVariadic === true &&
        pendingArg.optionsCanBreakVariadicArg !== false &&
        (current.value.startsWith("-") || ctx.pendingOption.consumed > 0)
      ) {
        allowOptionsBreak = true;
      }
    }
  }

  if (!blockNormalCandidates) {
    collectNormalCursorCandidates(ctx, scope, staticCandidates, activeArgs);
  } else if (
    allowOptionsBreak &&
    !ctx.afterDoubleDash &&
    !(ctx.hasSeenPositionalArg && ctx.subcommand.parserDirectives?.optionsMustPrecedeArguments)
  ) {
    pushOptionCandidates(
      staticCandidates,
      ctx.subcommand,
      ctx.persistentOptions,
      ctx.usedOptions,
      scope
    );
  }

  return {
    subcommand: ctx.subcommand,
    parentSubcommand: ctx.parentSubcommand,
    activeArgs,
    staticCandidates,
    tokens: tokenized.tokens.slice(ctx.commandTokenOffset),
  };
};

const resolveLoadSpecSync = (
  loadSpec: FigLoadSpec | undefined,
  registry: SpecRegistry
): FigSubcommand | null => {
  if (loadSpec === undefined || Predicate.isFunction(loadSpec)) return null;

  if (Predicate.isString(loadSpec)) return registry.getCached(loadSpec);

  return loadSpec;
};

const isSpecLocation = (value: FigSpecLocation | FigSubcommand): value is FigSpecLocation =>
  "type" in value && (value.type === "global" || value.type === "local");

const resolveLoadSpecAsync = async (
  loadSpec: FigLoadSpec | undefined,
  token: string,
  registry: SpecRegistry,
  executeCommand: FigExecuteCommandFunction | null
): Promise<FigSubcommand | null> => {
  if (loadSpec === undefined) return null;

  if (Predicate.isString(loadSpec)) return registry.load(loadSpec);

  if (!Predicate.isFunction(loadSpec)) return loadSpec;

  if (executeCommand === null) return null;

  try {
    const result = await loadSpec(token, executeCommand);

    if (result === undefined) return null;

    if (isReadonlyArray(result)) {
      // Only load built-in global specs; local workspace specs are forbidden (ADR 0143).
      const globalLoc = result.find((loc) => loc.type === "global");

      return globalLoc !== undefined ? registry.load(globalLoc.name) : null;
    }

    if (isSpecLocation(result)) {
      return result.type === "global" ? registry.load(result.name) : null;
    }

    return result;
  } catch {
    return null;
  }
};

type StepResult =
  | { readonly kind: "done" }
  | { readonly kind: "descended"; readonly child: FigSubcommand; readonly token: string }
  | {
      readonly kind: "delegateArg";
      readonly arg: FigArg;
      readonly token: string;
      readonly tokenIndex: number;
      readonly onMissAdvancePositional?: boolean;
    };

const stepPositionalToken = (token: string, index: number, ctx: WalkContext): StepResult => {
  const subArgs = normalizeArray(ctx.subcommand.args);
  const currentArg = subArgs[ctx.positionalArgIndex];
  ctx.hasSeenPositionalArg = true;

  if (currentArg !== undefined && argDelegates(currentArg)) {
    return { kind: "delegateArg", arg: currentArg, token, tokenIndex: index };
  }

  if (currentArg?.isOptional === true) {
    const nextDelegate = findOptionalDelegatedArg(subArgs, ctx.positionalArgIndex + 1);

    if (nextDelegate !== null) {
      return {
        kind: "delegateArg",
        arg: nextDelegate,
        token,
        tokenIndex: index,
        onMissAdvancePositional: !currentArg.isVariadic,
      };
    }
  }

  if (currentArg !== undefined && !currentArg.isVariadic) {
    ctx.positionalArgIndex += 1;
  }

  return { kind: "done" };
};

const stepCompletedToken = (token: string, index: number, ctx: WalkContext): StepResult => {
  if (!ctx.afterDoubleDash && token === "--") {
    ctx.pendingOption = null;
    ctx.afterDoubleDash = true;

    return { kind: "done" };
  }

  const pendingOutcome = consumePendingOptionArg(token, index, ctx);

  if (pendingOutcome !== null) return pendingOutcome;

  if (!ctx.afterDoubleDash && token.startsWith("-") && token !== "-") {
    return consumeOptionToken(token, index, ctx) ?? { kind: "done" };
  }

  if (!ctx.hasSeenPositionalArg && !ctx.afterDoubleDash) {
    const child = findSubcommandByName(ctx.subcommand, token);

    if (child !== undefined) {
      ctx.persistentOptions = collectPersistent(ctx.persistentOptions, ctx.subcommand);
      ctx.parentSubcommand = ctx.subcommand;
      ctx.subcommand = child;
      ctx.usedOptions = retainPersistentUses(ctx.usedOptions, ctx.persistentOptions);
      ctx.positionalArgIndex = 0;
      ctx.pendingOption = null;
      ctx.hasSeenPositionalArg = false;

      return { kind: "descended", child, token };
    }
  }

  return stepPositionalToken(token, index, ctx);
};

const resolveDelegatedArgSync = (
  arg: FigArg,
  token: string,
  registry: SpecRegistry
): FigSubcommand | null => {
  if (arg.loadSpec !== undefined) {
    const loaded = resolveLoadSpecSync(arg.loadSpec, registry);

    if (loaded !== null) return loaded;
  }

  if (arg.isCommand === true) return registry.getCached(commandBasename(token));

  return null;
};

const resolveDelegatedArgAsync = async (
  arg: FigArg,
  token: string,
  registry: SpecRegistry,
  executeCommand: FigExecuteCommandFunction | null
): Promise<FigSubcommand | null> => {
  if (arg.loadSpec !== undefined) {
    const loaded = await resolveLoadSpecAsync(arg.loadSpec, token, registry, executeCommand);

    if (loaded !== null) return loaded;
  }

  if (arg.isCommand === true) return registry.load(commandBasename(token));

  return null;
};

/** Synchronously resolve a command line against a loaded spec (no dynamic I/O). */
export const resolveSpecSync = (
  root: FigSubcommand,
  tokenized: TokenizedCommand,
  registry: SpecRegistry
): ResolutionState => {
  let ctx = createWalkContext(root, 0);

  for (let i = 1; i < tokenized.currentTokenIndex; i++) {
    const token = tokenized.tokens[i] ?? "";
    const outcome = stepCompletedToken(token, i, ctx);

    if (outcome.kind === "descended" && outcome.child.loadSpec !== undefined) {
      const loaded = resolveLoadSpecSync(outcome.child.loadSpec, registry);

      if (loaded !== null) ctx.subcommand = mergeLoadedSpec(outcome.child, loaded);
    } else if (outcome.kind === "delegateArg") {
      const delegated = resolveDelegatedArgSync(outcome.arg, outcome.token, registry);

      if (delegated !== null) {
        ctx = createWalkContext(delegated, outcome.tokenIndex);
      } else if (outcome.onMissAdvancePositional) {
        ctx.positionalArgIndex += 1;
      }
    }
  }

  return finalizeCursor(ctx, tokenized);
};

/** Resolve a command line against a spec, lazily loading referenced sub-specs if needed. */
export const resolveSpecAsync = async (
  root: FigSubcommand,
  tokenized: TokenizedCommand,
  registry: SpecRegistry,
  executeCommand: FigExecuteCommandFunction | null
): Promise<ResolutionState> => {
  let ctx = createWalkContext(root, 0);

  for (let i = 1; i < tokenized.currentTokenIndex; i++) {
    const token = tokenized.tokens[i] ?? "";
    const outcome = stepCompletedToken(token, i, ctx);

    if (outcome.kind === "descended" && outcome.child.loadSpec !== undefined) {
      const loaded = await resolveLoadSpecAsync(
        outcome.child.loadSpec,
        outcome.token,
        registry,
        executeCommand
      );

      if (loaded !== null) ctx.subcommand = mergeLoadedSpec(outcome.child, loaded);
    } else if (outcome.kind === "delegateArg") {
      const delegated = await resolveDelegatedArgAsync(
        outcome.arg,
        outcome.token,
        registry,
        executeCommand
      );

      if (delegated !== null) {
        ctx = createWalkContext(delegated, outcome.tokenIndex);
      } else if (outcome.onMissAdvancePositional) {
        ctx.positionalArgIndex += 1;
      }
    }
  }

  return finalizeCursor(ctx, tokenized);
};
