// Portions adapted from @fig/autocomplete-generators@2.4.0 (MIT)

import { Predicate } from "effect";
import type {
  FigExecuteCommandFunction,
  FigGenerator,
  FigGeneratorContext,
  FigSuggestion,
  FigTemplateSuggestion,
} from "./figTypes.ts";

export interface FilepathGeneratorOptions {
  readonly extensions?: ReadonlyArray<string>;
  readonly equals?: ReadonlyArray<string>;
  readonly matches?: RegExp;
  readonly filterFolders?: boolean;
  readonly editFileSuggestions?: Partial<FigSuggestion>;
  readonly editFolderSuggestions?: Partial<FigSuggestion>;
  readonly rootDirectory?: string;
  readonly showFolders?: "always" | "never" | "only";
}

export type DynamicValues =
  | ReadonlyArray<string>
  | ReadonlyArray<FigSuggestion>
  | ((
      tokens: ReadonlyArray<string>,
      executeCommand: FigExecuteCommandFunction,
      context: FigGeneratorContext
    ) => Promise<ReadonlyArray<FigSuggestion>>);

export interface ValueListOptions {
  readonly delimiter?: string;
  readonly values?: DynamicValues;
  readonly cache?: boolean;
  readonly insertDelimiter?: boolean;
  readonly allowRepeatedValues?: boolean;
}

export interface KeyValueOptions {
  readonly separator?: string;
  readonly keys?: DynamicValues;
  readonly values?: DynamicValues;
  readonly cache?: boolean | "keys" | "values";
  readonly insertSeparator?: boolean;
}

export interface KeyValueListOptions extends KeyValueOptions {
  readonly delimiter?: string;
  readonly insertDelimiter?: boolean;
  readonly allowRepeatedKeys?: boolean;
  readonly allowRepeatedValues?: boolean;
}

export interface AiGeneratorOptions {
  readonly name?: string;
  readonly prompt?: string | ((input: AiPromptContext) => Promise<string> | string);
  readonly message?: string | ((input: AiPromptContext) => Promise<string> | string);
  readonly postProcess?: (out: string) => FigSuggestion;
  readonly temperature?: number;
  readonly splitOn?: string;
}

export interface AiPromptContext {
  readonly tokens: ReadonlyArray<string>;
  readonly executeCommand: FigExecuteCommandFunction;
  readonly generatorContext: FigGeneratorContext;
}

const ensureTrailingSlash = (value: string): string => (value.endsWith("/") ? value : `${value}/`);

const expandShellPath = (rawPath: string, env: Readonly<Record<string, string>>): string => {
  const home = env.HOME ?? "~";

  const tildeExpanded =
    rawPath.startsWith("~") && (rawPath.length === 1 || rawPath.charAt(1) === "/")
      ? `${home}${rawPath.slice(1)}`
      : rawPath;

  const simpleExpanded = tildeExpanded.replace(
    /\$([A-Za-z0-9_]+)/g,
    (match, key: string) => env[key] ?? match
  );

  return simpleExpanded.replace(
    /\$\{([A-Za-z0-9_]+)(?::-([^}]+))?\}/g,
    (match, key: string, fallback: string | undefined) => env[key] ?? fallback ?? match
  );
};

/** Resolve the directory corresponding to a partially typed path relative to `cwd`. */
export const getCurrentInsertedDirectory = (
  cwd: string | null,
  searchTerm: string,
  context: FigGeneratorContext
): string => {
  if (cwd === null) return "/";

  const expanded = expandShellPath(searchTerm, context.environmentVariables);
  const slashIndex = expanded.lastIndexOf("/");

  if (slashIndex < 0) return ensureTrailingSlash(cwd);

  const dir = expanded.slice(0, slashIndex + 1);

  return dir.startsWith("/") ? dir : `${ensureTrailingSlash(cwd)}${dir}`;
};

/** Sort directory entries with non-dotfiles first, followed by dotfiles and `../`. */
export const sortFilesAlphabetically = (
  entries: ReadonlyArray<string>,
  skip: ReadonlyArray<string> = []
): Array<string> => {
  const skipSet = new Set(skip.map((item) => item.toLowerCase()));
  const kept = entries.filter((item) => item.length > 0 && !skipSet.has(item.toLowerCase()));
  const regular = kept.filter((item) => !item.startsWith(".")).sort((a, b) => a.localeCompare(b));
  const hidden = kept.filter((item) => item.startsWith(".")).sort((a, b) => a.localeCompare(b));

  return [...regular, ...hidden, "../"];
};

const matchesExtensions = (name: string, extensions: ReadonlySet<string>): boolean => {
  const parts = name.split(".");

  if (parts.length < 2) return false;

  let stacked = "";

  for (let i = parts.length - 1; i >= 1; i--) {
    const segment = parts[i] ?? "";
    stacked = stacked.length === 0 ? segment : `${segment}.${stacked}`;

    if (extensions.has(stacked)) return true;
  }

  return false;
};

const pathTrigger = (newToken: string, oldToken: string): boolean => {
  const oldSlash = oldToken.lastIndexOf("/");
  const newSlash = newToken.lastIndexOf("/");

  if (oldSlash !== newSlash) return true;

  if (oldSlash === -1) return false;

  return oldToken.slice(0, oldSlash) !== newToken.slice(0, newSlash);
};

const pathEntryPriority = (name: string): number => {
  if (name === "../") return 40;

  if (name.startsWith(".")) return 45;

  return 50;
};

interface MutablePathTemplateEntry {
  type: "file" | "folder";
  name: string;
  insertValue: string;
  priority: number;
  context: { readonly templateType: "filepaths" | "folders" };
  isDangerous?: boolean;
}

const makeTemplateEntry = (
  name: string,
  isFolder: boolean,
  isDangerous: boolean | undefined
): FigTemplateSuggestion => {
  const entry: MutablePathTemplateEntry = {
    type: isFolder ? "folder" : "file",
    name,
    insertValue: name,
    priority: pathEntryPriority(name),
    context: { templateType: isFolder ? "folders" : "filepaths" },
  };

  if (isDangerous !== undefined) entry.isDangerous = isDangerous;

  return entry;
};

const buildFilepathSuggestions = (
  entries: ReadonlyArray<string>,
  showFolders: "always" | "never" | "only",
  isDangerous: boolean | undefined
): Array<FigTemplateSuggestion> => {
  const out: Array<FigTemplateSuggestion> = [];

  for (const name of entries) {
    const isFolder = name.endsWith("/");

    if (isFolder && showFolders === "never") continue;

    if (!isFolder && showFolders === "only") continue;

    out.push(makeTemplateEntry(name, isFolder, isDangerous));
  }

  return out;
};

const filterPathSuggestions = (
  suggestions: ReadonlyArray<FigTemplateSuggestion>,
  options: FilepathGeneratorOptions
): ReadonlyArray<FigTemplateSuggestion> => {
  const extensions = new Set(options.extensions ?? []);
  const equals = new Set(options.equals ?? []);
  const hasFilter = extensions.size > 0 || equals.size > 0 || options.matches !== undefined;

  if (!hasFilter) return suggestions;

  return suggestions.filter((item) => {
    const name = Predicate.isString(item.name) ? item.name : "";

    if (!options.filterFolders && item.type === "folder") return true;

    if (equals.has(name)) return true;

    if (options.matches !== undefined && options.matches.test(name)) return true;

    return matchesExtensions(name, extensions);
  });
};

const applyPathEdits = (
  suggestions: ReadonlyArray<FigTemplateSuggestion>,
  options: FilepathGeneratorOptions
): ReadonlyArray<FigSuggestion> => {
  if (options.editFileSuggestions === undefined && options.editFolderSuggestions === undefined) {
    return suggestions;
  }

  return suggestions.map((item) => {
    const edit = item.type === "file" ? options.editFileSuggestions : options.editFolderSuggestions;

    return edit === undefined ? item : { ...item, ...edit };
  });
};

const makeFilepathsGenerator = (options: FilepathGeneratorOptions = {}): FigGenerator => {
  const showFolders = options.showFolders ?? "always";

  return {
    trigger: pathTrigger,
    getQueryTerm: (token) => token.slice(token.lastIndexOf("/") + 1),
    custom: async (_tokens, executeCommand, generatorContext) => {
      const baseDir = options.rootDirectory ?? generatorContext.currentWorkingDirectory;

      const targetDir = getCurrentInsertedDirectory(
        baseDir,
        generatorContext.searchTerm,
        generatorContext
      );

      try {
        const result = await executeCommand({
          command: "ls",
          args: ["-1ApL"],
          cwd: targetDir,
        });

        const sorted = sortFilesAlphabetically(result.stdout.split("\n"), [".DS_Store"]);
        const built = buildFilepathSuggestions(sorted, showFolders, generatorContext.isDangerous);

        return applyPathEdits(filterPathSuggestions(built, options), options);
      } catch {
        return [];
      }
    },
  };
};

export const filepaths: ((options?: FilepathGeneratorOptions) => FigGenerator) & FigGenerator =
  Object.assign(makeFilepathsGenerator, Object.freeze(makeFilepathsGenerator()));

export const folders: (() => FigGenerator) & FigGenerator = Object.assign(
  () => makeFilepathsGenerator({ showFolders: "only" }),
  Object.freeze(makeFilepathsGenerator({ showFolders: "only" }))
);

const suggestionCache = new WeakMap<object, ReadonlyArray<FigSuggestion>>();

const appendSuffix = (
  suggestions: ReadonlyArray<FigSuggestion>,
  suffix: string
): ReadonlyArray<FigSuggestion> => {
  if (suffix.length === 0) return suggestions;

  return suggestions.map((item) => {
    if (item.insertValue !== undefined || !Predicate.isString(item.name)) return item;

    return { ...item, insertValue: `${item.name}${suffix}` };
  });
};

const normalizeDynamicValues = async (
  source: DynamicValues,
  suffix: string,
  useCache: boolean,
  tokens: ReadonlyArray<string>,
  executeCommand: FigExecuteCommandFunction,
  context: FigGeneratorContext
): Promise<ReadonlyArray<FigSuggestion>> => {
  if (useCache) {
    const cached = suggestionCache.get(source);

    if (cached !== undefined) return cached;
  }

  let resolved: ReadonlyArray<FigSuggestion>;

  if (Predicate.isFunction(source)) {
    resolved = await source(tokens, executeCommand, context);
  } else {
    resolved = source.map((entry) => (Predicate.isString(entry) ? { name: entry } : entry));
  }

  const withSuffix = appendSuffix(resolved, suffix);

  if (useCache) suggestionCache.set(source, withSuffix);

  return withSuffix;
};

const removeUsedSuggestions = (
  used: ReadonlyArray<string>,
  suggestions: ReadonlyArray<FigSuggestion>
): ReadonlyArray<FigSuggestion> => {
  const seen = new Set(used);

  return suggestions.filter((item) => {
    if (item.name === undefined) return true;

    if (Predicate.isString(item.name)) return !seen.has(item.name);

    return !item.name.some((entry) => seen.has(entry));
  });
};

const shouldCachePart = (isKey: boolean, cache: boolean | "keys" | "values"): boolean => {
  if (Predicate.isString(cache)) return isKey ? cache === "keys" : cache === "values";

  return cache;
};

export const valueList = (options: ValueListOptions = {}): FigGenerator => {
  const delimiter = options.delimiter ?? ",";
  const values = options.values ?? [];
  const cache = options.cache ?? false;
  const suffix = options.insertDelimiter ? delimiter : "";

  return {
    trigger: (newToken, oldToken) =>
      newToken.lastIndexOf(delimiter) !== oldToken.lastIndexOf(delimiter),
    getQueryTerm: (token) => token.slice(token.lastIndexOf(delimiter) + delimiter.length),
    custom: async (tokens, executeCommand, context) => {
      const out = await normalizeDynamicValues(
        values,
        suffix,
        cache,
        tokens,
        executeCommand,
        context
      );

      if (options.allowRepeatedValues) return out;

      const last = tokens[tokens.length - 1] ?? "";

      return removeUsedSuggestions(last.split(delimiter), out);
    },
  };
};

export const keyValue = (options: KeyValueOptions = {}): FigGenerator => {
  const separator = options.separator ?? "=";
  const keys = options.keys ?? [];
  const values = options.values ?? [];
  const cache = options.cache ?? false;
  const insertSeparator = options.insertSeparator ?? true;

  return {
    trigger: (newToken, oldToken) => newToken.indexOf(separator) !== oldToken.indexOf(separator),
    getQueryTerm: (token) => token.slice(token.indexOf(separator) + 1),
    custom: async (tokens, executeCommand, context) => {
      const last = tokens[tokens.length - 1] ?? "";
      const isKey = !last.includes(separator);
      const source = isKey ? keys : values;
      const suffix = isKey && insertSeparator ? separator : "";

      return normalizeDynamicValues(
        source,
        suffix,
        shouldCachePart(isKey, cache),
        tokens,
        executeCommand,
        context
      );
    },
  };
};

export const keyValueList = (options: KeyValueListOptions = {}): FigGenerator => {
  const separator = options.separator ?? "=";
  const delimiter = options.delimiter ?? ",";
  const keys = options.keys ?? [];
  const values = options.values ?? [];
  const cache = options.cache ?? false;
  const insertSeparator = options.insertSeparator ?? true;
  const insertDelimiter = options.insertDelimiter ?? false;

  const lastBoundary = (token: string): number =>
    Math.max(token.lastIndexOf(separator), token.lastIndexOf(delimiter));

  return {
    trigger: (newToken, oldToken) => lastBoundary(newToken) !== lastBoundary(oldToken),
    getQueryTerm: (token) => token.slice(lastBoundary(token) + 1),
    custom: async (tokens, executeCommand, context) => {
      const last = tokens[tokens.length - 1] ?? "";
      const index = lastBoundary(last);
      const isKey = index === -1 || last.slice(index, index + separator.length) !== separator;
      const source = isKey ? keys : values;
      const suffix = isKey ? (insertSeparator ? separator : "") : insertDelimiter ? delimiter : "";

      const out = await normalizeDynamicValues(
        source,
        suffix,
        shouldCachePart(isKey, cache),
        tokens,
        executeCommand,
        context
      );

      if (isKey) {
        if (options.allowRepeatedKeys) return out;

        const usedKeys = last
          .split(delimiter)
          .map((part) => part.slice(0, part.indexOf(separator)));

        return removeUsedSuggestions(usedKeys, out);
      }

      if (options.allowRepeatedValues ?? true) return out;

      const usedValues = last
        .split(delimiter)
        .map((part) => part.slice(part.indexOf(separator) + separator.length));

      return removeUsedSuggestions(usedValues, out);
    },
  };
};

/** Model-based suggestions are out of scope for v1 (ADR 0143), so Fig's `ai` generator is a no-op. */
export const ai = (_options: AiGeneratorOptions): FigGenerator => ({
  custom: async () => [],
});

interface ScanStep {
  readonly text: string;
  readonly nextIndex: number;
}

const scanJsonString = (input: string, start: number): ScanStep => {
  let i = start + 1;

  while (i < input.length) {
    const ch = input[i] ?? "";

    if (ch === "\\") {
      i += 2;
      continue;
    }

    if (ch === '"') return { text: input.slice(start, i + 1), nextIndex: i + 1 };

    i += 1;
  }

  return { text: input.slice(start), nextIndex: input.length };
};

const skipLineComment = (input: string, start: number): number => {
  let i = start + 2;

  while (i < input.length && input[i] !== "\n") i += 1;

  return i;
};

const skipBlockComment = (input: string, start: number): number => {
  let i = start + 2;

  while (i + 1 < input.length && !(input[i] === "*" && input[i + 1] === "/")) i += 1;

  return Math.min(input.length, i + 2);
};

/** Strip `//` and `/* ... *\/` comments from JSONC text while preserving strings. */
export const stripJsonComments = (input: string): string => {
  let result = "";
  let i = 0;

  while (i < input.length) {
    const ch = input[i] ?? "";
    const next = input[i + 1] ?? "";

    if (ch === '"') {
      const scanned = scanJsonString(input, i);
      result += scanned.text;
      i = scanned.nextIndex;
      continue;
    }

    if (ch === "/" && next === "/") {
      i = skipLineComment(input, i);
      continue;
    }

    if (ch === "/" && next === "*") {
      i = skipBlockComment(input, i);
      continue;
    }

    result += ch;
    i += 1;
  }

  return result;
};

export default stripJsonComments;
