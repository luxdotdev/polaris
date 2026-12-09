import { Predicate } from "effect";
import type {
  FigArg,
  FigExecuteCommandFunction,
  FigFilterStrategy,
  FigLoadSpec,
  FigOption,
  FigSingleOrArray,
  FigSpecLocation,
  FigSubcommand,
  FigSuggestion,
  FigSuggestionType,
} from "./figTypes.ts";
import type { RawCandidate } from "./rank.ts";
import type { SpecRegistry, SuggestionKind, TokenizedCommand } from "./types.ts";

export interface ActiveArgTarget {
  readonly arg: FigArg;
  readonly query: string;
  readonly replaceStart: number;
  readonly replaceEnd: number;
  readonly filterStrategy: FigFilterStrategy;
}

export interface ResolutionState {
  readonly subcommand: FigSubcommand;
  readonly parentSubcommand: FigSubcommand | null;
  readonly activeArgs: ReadonlyArray<ActiveArgTarget>;
  readonly staticCandidates: ReadonlyArray<RawCandidate>;
  readonly tokens: ReadonlyArray<string>;
}

const isReadonlyArray = <T>(value: T | ReadonlyArray<T>): value is ReadonlyArray<T> =>
  Array.isArray(value);

export const normalizeArray = <T>(value: FigSingleOrArray<T> | undefined): ReadonlyArray<T> => {
  if (value === undefined) return [];

  return isReadonlyArray(value) ? value : [value];
};

export const normalizeNames = (name: FigSingleOrArray<string> | undefined): ReadonlyArray<string> =>
  normalizeArray(name).filter((entry) => entry.length > 0);

const mapSuggestionKind = (
  type: FigSuggestionType | undefined,
  fallback: SuggestionKind
): SuggestionKind => {
  if (type === undefined || type === "mixin") return fallback;

  return type;
};

const getSeparators = (subcommand: FigSubcommand): ReadonlyArray<string> => {
  const configured = normalizeArray(subcommand.parserDirectives?.optionArgSeparators);

  return configured.length > 0 ? configured : ["="];
};

const optionRepeatLimit = (option: FigOption): number => {
  if (option.isRepeatable === true) return Number.POSITIVE_INFINITY;

  if (Predicate.isNumber(option.isRepeatable)) return option.isRepeatable;

  return 1;
};

const optionCanRepeat = (option: FigOption, used: ReadonlyMap<FigOption, number>): boolean =>
  (used.get(option) ?? 0) < optionRepeatLimit(option);

const optionRequiresSeparator = (option: FigOption): string | null => {
  if (Predicate.isString(option.requiresSeparator)) return option.requiresSeparator;

  if (option.requiresSeparator === true || option.requiresEquals === true) return "=";

  return null;
};

const availableOptions = (
  subcommand: FigSubcommand,
  persistent: ReadonlyArray<FigOption>
): ReadonlyArray<FigOption> => {
  const local = subcommand.options ?? [];

  if (persistent.length === 0) return local;

  const seenNames = new Set<string>();

  for (const opt of local) {
    for (const name of normalizeNames(opt.name)) seenNames.add(name);
  }

  const inherited = persistent.filter(
    (opt) => !normalizeNames(opt.name).some((name) => seenNames.has(name))
  );

  return [...local, ...inherited];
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
    ctx.pendingOption = { option: last, argIndex: 0 };
  }

  return true;
};

const consumeOptionToken = (token: string, ctx: WalkContext): boolean => {
  const options = availableOptions(ctx.subcommand, ctx.persistentOptions);
  const separators = getSeparators(ctx.subcommand);
  const withSep = matchOptionWithSeparator(token, options, separators);

  if (withSep !== null) {
    if (
      !optionCanRepeat(withSep.option, ctx.usedOptions) &&
      withSep.option.isRepeatable === false
    ) {
      return false;
    }

    recordOptionUse(ctx.usedOptions, withSep.option);
    const args = normalizeArray(withSep.option.args);

    if (args.length > 1) ctx.pendingOption = { option: withSep.option, argIndex: 1 };

    return true;
  }

  const exact = findOptionByName(options, token);

  if (exact !== undefined) {
    if (!optionCanRepeat(exact, ctx.usedOptions) && exact.isRepeatable === false) return false;

    recordOptionUse(ctx.usedOptions, exact);
    const args = normalizeArray(exact.args);

    if (args.length > 0 && optionRequiresSeparator(exact) === null) {
      ctx.pendingOption = { option: exact, argIndex: 0 };
    }

    return true;
  }

  return consumeShortOptionChain(token, options, ctx);
};

const consumePendingOptionArg = (token: string, ctx: WalkContext): boolean => {
  if (ctx.pendingOption === null) return false;

  const args = normalizeArray(ctx.pendingOption.option.args);
  const currentArg = args[ctx.pendingOption.argIndex];

  if (currentArg === undefined) {
    ctx.pendingOption = null;

    return false;
  }

  const looksLikeOption = !ctx.afterDoubleDash && token.startsWith("-") && token !== "-";

  const canBreak =
    currentArg.isOptional === true ||
    (currentArg.isVariadic === true && currentArg.optionsCanBreakVariadicArg !== false);

  if (looksLikeOption && canBreak) {
    ctx.pendingOption = null;

    return false;
  }

  if (!currentArg.isVariadic) {
    ctx.pendingOption.argIndex += 1;

    if (ctx.pendingOption.argIndex >= args.length) ctx.pendingOption = null;
  }

  return true;
};

const isExcluded = (option: FigOption, used: ReadonlyMap<FigOption, number>): boolean => {
  const names = normalizeNames(option.name);
  const ownExclusions = new Set(option.exclusiveOn ?? []);

  for (const usedOpt of used.keys()) {
    const usedNames = normalizeNames(usedOpt.name);

    if (usedNames.some((name) => ownExclusions.has(name))) return true;

    const usedExclusions = usedOpt.exclusiveOn ?? [];

    if (names.some((name) => usedExclusions.includes(name))) return true;
  }

  return false;
};

const hasUnmetDependency = (option: FigOption, used: ReadonlyMap<FigOption, number>): boolean => {
  const usedNames = new Set<string>();

  for (const usedOpt of used.keys()) {
    for (const name of normalizeNames(usedOpt.name)) usedNames.add(name);
  }

  for (const usedOpt of used.keys()) {
    const deps = usedOpt.dependsOn ?? [];

    if (deps.length === 0) continue;

    const optNames = normalizeNames(option.name);

    if (optNames.some((name) => deps.includes(name) && !usedNames.has(name))) return true;
  }

  return false;
};

interface CandidateScope {
  readonly query: string;
  readonly replaceStart: number;
  readonly replaceEnd: number;
  readonly filterStrategy: FigFilterStrategy;
}

interface MutableCandidate {
  name: string;
  displayName: string;
  insertValue: string;
  kind: SuggestionKind;
  priority: number;
  replaceStart: number;
  replaceEnd: number;
  query: string;
  filterStrategy?: FigFilterStrategy;
  description?: string;
  hidden?: boolean;
  isDangerous?: boolean;
  deprecated?: boolean;
}

interface CandidateMeta {
  readonly description?: string;
  readonly hidden?: boolean;
  readonly isDangerous?: boolean;
  readonly deprecated?: boolean | object;
}

const applyCandidateMeta = (target: MutableCandidate, meta: CandidateMeta): RawCandidate => {
  if (meta.description !== undefined) target.description = meta.description;

  if (meta.hidden) target.hidden = true;

  if (meta.isDangerous) target.isDangerous = true;

  if (meta.deprecated) target.deprecated = true;

  return target;
};

const pushFigSuggestion = (
  out: Array<RawCandidate>,
  entry: string | FigSuggestion,
  fallbackKind: SuggestionKind,
  scope: CandidateScope
): void => {
  if (Predicate.isString(entry)) {
    out.push({
      name: entry,
      displayName: entry,
      insertValue: entry,
      kind: fallbackKind,
      priority: 50,
      replaceStart: scope.replaceStart,
      replaceEnd: scope.replaceEnd,
      query: scope.query,
      filterStrategy: scope.filterStrategy,
    });

    return;
  }

  const names = normalizeNames(entry.name);
  const kind = mapSuggestionKind(entry.type, fallbackKind);

  for (const name of names) {
    out.push(
      applyCandidateMeta(
        {
          name,
          displayName: entry.displayName ?? name,
          insertValue: entry.insertValue ?? name,
          kind,
          priority: entry.priority ?? 50,
          replaceStart: scope.replaceStart,
          replaceEnd: scope.replaceEnd,
          query: scope.query,
          filterStrategy: scope.filterStrategy,
        },
        entry
      )
    );
  }
};

const pushArgCandidates = (
  out: Array<RawCandidate>,
  activeArgs: Array<ActiveArgTarget>,
  arg: FigArg,
  scope: CandidateScope
): void => {
  const strategy = arg.filterStrategy ?? scope.filterStrategy;
  const argScope: CandidateScope = { ...scope, filterStrategy: strategy };

  activeArgs.push({
    arg,
    query: scope.query,
    replaceStart: scope.replaceStart,
    replaceEnd: scope.replaceEnd,
    filterStrategy: strategy,
  });

  for (const entry of arg.suggestions ?? []) {
    pushFigSuggestion(out, entry, "arg", argScope);
  }

  if (arg.suggestCurrentToken && scope.query.length > 0) {
    out.push({
      name: scope.query,
      displayName: scope.query,
      insertValue: scope.query,
      kind: "arg",
      priority: 75,
      replaceStart: scope.replaceStart,
      replaceEnd: scope.replaceEnd,
      query: scope.query,
      filterStrategy: "prefix",
    });
  }
};

const pushSubcommandCandidates = (
  out: Array<RawCandidate>,
  subcommand: FigSubcommand,
  scope: CandidateScope
): void => {
  for (const child of subcommand.subcommands ?? []) {
    for (const name of normalizeNames(child.name)) {
      out.push(
        applyCandidateMeta(
          {
            name,
            displayName: child.displayName ?? name,
            insertValue: child.insertValue ?? name,
            kind: "subcommand",
            priority: child.priority ?? 50,
            replaceStart: scope.replaceStart,
            replaceEnd: scope.replaceEnd,
            query: scope.query,
            filterStrategy: scope.filterStrategy,
          },
          child
        )
      );
    }
  }
};

const pushSingleOption = (
  out: Array<RawCandidate>,
  option: FigOption,
  usedOptions: ReadonlyMap<FigOption, number>,
  scope: CandidateScope
): void => {
  if (!optionCanRepeat(option, usedOptions) || isExcluded(option, usedOptions)) return;

  const sep = optionRequiresSeparator(option);
  const priority = (option.priority ?? 50) + (hasUnmetDependency(option, usedOptions) ? 15 : 0);

  for (const name of normalizeNames(option.name)) {
    const insertValue = option.insertValue ?? (sep !== null ? `${name}${sep}` : name);

    out.push(
      applyCandidateMeta(
        {
          name,
          displayName: option.displayName ?? name,
          insertValue,
          kind: "option",
          priority,
          replaceStart: scope.replaceStart,
          replaceEnd: scope.replaceEnd,
          query: scope.query,
          filterStrategy: scope.filterStrategy,
        },
        option
      )
    );
  }
};

const pushOptionCandidates = (
  out: Array<RawCandidate>,
  ctx: WalkContext,
  scope: CandidateScope
): void => {
  for (const option of availableOptions(ctx.subcommand, ctx.persistentOptions)) {
    pushSingleOption(out, option, ctx.usedOptions, scope);
  }
};

const resolveSeparatorOptionAtCursor = (
  ctx: WalkContext,
  tokenized: TokenizedCommand,
  strategy: FigFilterStrategy
): ResolutionState | null => {
  if (ctx.afterDoubleDash) return null;

  const current = tokenized.currentToken;
  const options = availableOptions(ctx.subcommand, ctx.persistentOptions);
  const withSep = matchOptionWithSeparator(current.value, options, getSeparators(ctx.subcommand));

  if (withSep === null || !optionCanRepeat(withSep.option, ctx.usedOptions)) return null;

  const firstArg = normalizeArray(withSep.option.args)[0];

  if (firstArg === undefined) return null;

  const staticCandidates: Array<RawCandidate> = [];
  const activeArgs: Array<ActiveArgTarget> = [];

  pushArgCandidates(staticCandidates, activeArgs, firstArg, {
    query: withSep.value,
    replaceStart: current.start + withSep.valueOffset,
    replaceEnd: current.end,
    filterStrategy: firstArg.filterStrategy ?? strategy,
  });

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

  if (allowOptions) pushOptionCandidates(staticCandidates, ctx, scope);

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

  const scope: CandidateScope = {
    query: current.value,
    replaceStart: current.start,
    replaceEnd: current.end,
    filterStrategy: strategy,
  };

  const staticCandidates: Array<RawCandidate> = [];
  const activeArgs: Array<ActiveArgTarget> = [];
  let blockSubcommandSuggestions = false;

  if (ctx.pendingOption !== null) {
    const pendingArg = normalizeArray(ctx.pendingOption.option.args)[ctx.pendingOption.argIndex];

    if (pendingArg !== undefined) {
      pushArgCandidates(staticCandidates, activeArgs, pendingArg, scope);
      blockSubcommandSuggestions = pendingArg.isOptional !== true;
    }
  }

  if (!blockSubcommandSuggestions) {
    collectNormalCursorCandidates(ctx, scope, staticCandidates, activeArgs);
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
  | { readonly kind: "delegateCommand"; readonly command: string; readonly tokenIndex: number }
  | {
      readonly kind: "delegateLoadSpec";
      readonly loadSpec: FigLoadSpec;
      readonly token: string;
      readonly tokenIndex: number;
    };

const stepCompletedToken = (token: string, index: number, ctx: WalkContext): StepResult => {
  if (!ctx.afterDoubleDash && token === "--") {
    ctx.pendingOption = null;
    ctx.afterDoubleDash = true;

    return { kind: "done" };
  }

  if (consumePendingOptionArg(token, ctx)) return { kind: "done" };

  if (!ctx.afterDoubleDash && token.startsWith("-") && token !== "-") {
    consumeOptionToken(token, ctx);

    return { kind: "done" };
  }

  if (!ctx.hasSeenPositionalArg && !ctx.afterDoubleDash) {
    const child = findSubcommandByName(ctx.subcommand, token);

    if (child !== undefined) {
      ctx.persistentOptions = collectPersistent(ctx.persistentOptions, ctx.subcommand);
      ctx.parentSubcommand = ctx.subcommand;
      ctx.subcommand = child;
      ctx.usedOptions = new Map();
      ctx.positionalArgIndex = 0;
      ctx.pendingOption = null;
      ctx.hasSeenPositionalArg = false;

      return { kind: "descended", child, token };
    }
  }

  const subArgs = normalizeArray(ctx.subcommand.args);
  const currentArg = subArgs[ctx.positionalArgIndex];
  ctx.hasSeenPositionalArg = true;

  if (currentArg?.isCommand) {
    return { kind: "delegateCommand", command: token, tokenIndex: index };
  }

  if (currentArg?.loadSpec !== undefined) {
    return { kind: "delegateLoadSpec", loadSpec: currentArg.loadSpec, token, tokenIndex: index };
  }

  if (currentArg !== undefined && !currentArg.isVariadic) {
    ctx.positionalArgIndex += 1;
  }

  return { kind: "done" };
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
    } else if (outcome.kind === "delegateCommand") {
      const delegated = registry.getCached(outcome.command);

      if (delegated !== null) ctx = createWalkContext(delegated, outcome.tokenIndex);
    } else if (outcome.kind === "delegateLoadSpec") {
      const delegated = resolveLoadSpecSync(outcome.loadSpec, registry);

      if (delegated !== null) ctx = createWalkContext(delegated, outcome.tokenIndex);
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
    } else if (outcome.kind === "delegateCommand") {
      const delegated = await registry.load(outcome.command);

      if (delegated !== null) ctx = createWalkContext(delegated, outcome.tokenIndex);
    } else if (outcome.kind === "delegateLoadSpec") {
      const delegated = await resolveLoadSpecAsync(
        outcome.loadSpec,
        outcome.token,
        registry,
        executeCommand
      );

      if (delegated !== null) ctx = createWalkContext(delegated, outcome.tokenIndex);
    }
  }

  return finalizeCursor(ctx, tokenized);
};
