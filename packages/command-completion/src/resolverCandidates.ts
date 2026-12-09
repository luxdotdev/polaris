import { Predicate } from "effect";
import type {
  FigArg,
  FigFilterStrategy,
  FigOption,
  FigSingleOrArray,
  FigSubcommand,
  FigSuggestion,
  FigSuggestionType,
} from "./figTypes.ts";
import type { RawCandidate } from "./rank.ts";
import type { QuoteKind, SuggestionKind } from "./types.ts";

export interface ActiveArgTarget {
  readonly arg: FigArg;
  readonly query: string;
  readonly replaceStart: number;
  readonly replaceEnd: number;
  readonly filterStrategy: FigFilterStrategy;
  readonly rawPrefix?: string;
  readonly rawSuffix?: string;
  readonly initialQuote?: QuoteKind;
}

export interface CandidateScope {
  readonly query: string;
  readonly replaceStart: number;
  readonly replaceEnd: number;
  readonly filterStrategy: FigFilterStrategy;
  readonly rawPrefix?: string;
  readonly rawSuffix?: string;
  readonly initialQuote?: QuoteKind;
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

export const isReadonlyArray = <T>(value: T | ReadonlyArray<T>): value is ReadonlyArray<T> =>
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

export const optionRepeatLimit = (option: FigOption): number => {
  if (option.isRepeatable === true) return Number.POSITIVE_INFINITY;

  if (Predicate.isNumber(option.isRepeatable)) return option.isRepeatable;

  return 1;
};

export const optionCanRepeat = (option: FigOption, used: ReadonlyMap<FigOption, number>): boolean =>
  (used.get(option) ?? 0) < optionRepeatLimit(option);

export const optionRequiresSeparator = (option: FigOption): string | null => {
  if (Predicate.isString(option.requiresSeparator)) return option.requiresSeparator;

  if (option.requiresSeparator === true || option.requiresEquals === true) return "=";

  return null;
};

export const availableOptions = (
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

export const pushFigSuggestion = (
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

export const pushArgCandidates = (
  out: Array<RawCandidate>,
  activeArgs: Array<ActiveArgTarget>,
  arg: FigArg,
  scope: CandidateScope
): void => {
  const strategy = arg.filterStrategy ?? scope.filterStrategy;
  const argScope: CandidateScope = { ...scope, filterStrategy: strategy };

  const target: Mutable<ActiveArgTarget> = {
    arg,
    query: scope.query,
    replaceStart: scope.replaceStart,
    replaceEnd: scope.replaceEnd,
    filterStrategy: strategy,
  };

  if (scope.rawPrefix !== undefined) target.rawPrefix = scope.rawPrefix;

  if (scope.rawSuffix !== undefined) target.rawSuffix = scope.rawSuffix;

  if (scope.initialQuote !== undefined) target.initialQuote = scope.initialQuote;

  activeArgs.push(target);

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

export const pushSubcommandCandidates = (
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

export const pushOptionCandidates = (
  out: Array<RawCandidate>,
  subcommand: FigSubcommand,
  persistentOptions: ReadonlyArray<FigOption>,
  usedOptions: ReadonlyMap<FigOption, number>,
  scope: CandidateScope
): void => {
  for (const option of availableOptions(subcommand, persistentOptions)) {
    pushSingleOption(out, option, usedOptions, scope);
  }
};
