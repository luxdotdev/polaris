// Portions adapted from withfig/autocomplete-tools@18e5c67 (MIT)

/** Type definitions matching `@withfig/autocomplete-types@1.31.0` (`18e5c67`) without global namespaces. */

export type FigTemplateString = "filepaths" | "folders" | "history" | "help";

export type FigTemplate = FigTemplateString | ReadonlyArray<FigTemplateString>;

export type FigSuggestionType =
  | "folder"
  | "file"
  | "arg"
  | "subcommand"
  | "option"
  | "special"
  | "mixin"
  | "shortcut";

export type FigSingleOrArray<T> = T | ReadonlyArray<T>;

export type FigFilterStrategy = "fuzzy" | "prefix" | "default";

export type FigSpecLocation =
  | { readonly type: "local"; readonly path?: string; readonly name: string }
  | { readonly type: "global"; readonly name: string };

export interface FigExecuteCommandInput {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly timeout?: number;
}

export interface FigExecuteCommandOutput {
  readonly stdout: string;
  readonly stderr: string;
  readonly status: number;
}

export type FigExecuteCommandFunction = (
  input: FigExecuteCommandInput
) => Promise<FigExecuteCommandOutput>;

export interface FigShellContext {
  readonly currentWorkingDirectory: string;
  readonly environmentVariables: Readonly<Record<string, string>>;
  readonly currentProcess: string;
  readonly sshPrefix: string;
}

export interface FigGeneratorContext extends FigShellContext {
  readonly isDangerous?: boolean;
  readonly searchTerm: string;
}

export interface FigBaseSuggestion {
  readonly displayName?: string;
  readonly insertValue?: string;
  readonly replaceValue?: string;
  readonly description?: string;
  readonly icon?: string;
  readonly isDangerous?: boolean;
  readonly priority?: number;
  readonly hidden?: boolean;
  readonly deprecated?: boolean | Omit<FigBaseSuggestion, "deprecated">;
  readonly previewComponent?: string;
}

export interface FigSuggestion extends FigBaseSuggestion {
  readonly name?: FigSingleOrArray<string>;
  readonly type?: FigSuggestionType;
}

export type FigTemplateSuggestionContext =
  | { readonly templateType: "filepaths" }
  | { readonly templateType: "folders" }
  | { readonly templateType: "help" }
  | { readonly templateType: "history" };

export interface FigTemplateSuggestion extends FigSuggestion {
  readonly context: FigTemplateSuggestionContext;
}

export type FigLoadSpec =
  | string
  | FigSubcommand
  | ((
      token: string,
      executeCommand: FigExecuteCommandFunction
    ) => Promise<FigSpecLocation | ReadonlyArray<FigSpecLocation> | FigSubcommand | undefined>);

export interface FigParserDirectives {
  readonly flagsArePosixNoncompliant?: boolean;
  readonly optionsMustPrecedeArguments?: boolean;
  readonly optionArgSeparators?: FigSingleOrArray<string>;
}

export interface FigSubcommand extends FigBaseSuggestion {
  readonly name: FigSingleOrArray<string>;
  readonly subcommands?: ReadonlyArray<FigSubcommand>;
  readonly requiresSubcommand?: boolean;
  readonly options?: ReadonlyArray<FigOption>;
  readonly args?: FigSingleOrArray<FigArg>;
  readonly filterStrategy?: FigFilterStrategy;
  readonly additionalSuggestions?: ReadonlyArray<string | FigSuggestion>;
  readonly loadSpec?: FigLoadSpec;
  readonly generateSpec?: (
    tokens: ReadonlyArray<string>,
    executeCommand: FigExecuteCommandFunction
  ) => Promise<FigSpec | undefined>;
  readonly parserDirectives?: FigParserDirectives;
  readonly cache?: boolean;
}

export interface FigOption extends FigBaseSuggestion {
  readonly name: FigSingleOrArray<string>;
  readonly args?: FigSingleOrArray<FigArg>;
  readonly isPersistent?: boolean;
  readonly isRequired?: boolean;
  readonly requiresEquals?: boolean;
  readonly requiresSeparator?: boolean | string;
  readonly isRepeatable?: boolean | number;
  readonly exclusiveOn?: ReadonlyArray<string>;
  readonly dependsOn?: ReadonlyArray<string>;
}

export interface FigArg {
  readonly name?: string;
  readonly description?: string;
  readonly isDangerous?: boolean;
  readonly suggestions?: ReadonlyArray<string | FigSuggestion>;
  readonly template?: FigTemplate;
  readonly generators?: FigSingleOrArray<FigGenerator>;
  readonly filterStrategy?: FigFilterStrategy;
  readonly suggestCurrentToken?: boolean;
  readonly isVariadic?: boolean;
  readonly optionsCanBreakVariadicArg?: boolean;
  readonly isOptional?: boolean;
  readonly isCommand?: boolean;
  readonly isScript?: boolean;
  readonly isModule?: string;
  readonly debounce?: boolean;
  readonly default?: string;
  readonly loadSpec?: FigLoadSpec;
}

export interface FigCache {
  readonly strategy?: "max-age" | "stale-while-revalidate";
  readonly ttl?: number;
  readonly cacheByDirectory?: boolean;
  readonly cacheKey?: string;
}

export type FigScript =
  | string
  | ReadonlyArray<string>
  | FigExecuteCommandInput
  | ((tokens: ReadonlyArray<string>) => string | ReadonlyArray<string> | FigExecuteCommandInput);

export type FigTrigger =
  | string
  | ((newToken: string, oldToken: string) => boolean)
  | { readonly on: "change" }
  | { readonly on: "threshold"; readonly length: number }
  | { readonly on: "match"; readonly string: FigSingleOrArray<string> };

export type FigQueryTerm = string | ((token: string) => string);

export interface FigGenerator {
  readonly template?: FigTemplate;
  readonly filterTemplateSuggestions?: (
    suggestions: ReadonlyArray<FigTemplateSuggestion>
  ) => ReadonlyArray<FigSuggestion>;
  readonly script?: FigScript;
  readonly scriptTimeout?: number;
  readonly postProcess?: (
    out: string,
    tokens: ReadonlyArray<string>
  ) => ReadonlyArray<FigSuggestion | null | undefined>;
  readonly splitOn?: string;
  readonly trigger?: FigTrigger;
  readonly getQueryTerm?: FigQueryTerm;
  readonly custom?: (
    tokens: ReadonlyArray<string>,
    executeCommand: FigExecuteCommandFunction,
    generatorContext: FigGeneratorContext
  ) => Promise<ReadonlyArray<FigSuggestion | null | undefined>>;
  readonly cache?: FigCache;
}

export interface FigVersionedSpecDescriptor {
  readonly versionedSpecPath: string;
  readonly version?: string;
}

export type FigSpec =
  | FigSubcommand
  | ((version?: string) => FigSubcommand | FigVersionedSpecDescriptor);
