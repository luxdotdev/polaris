export { complete, completeSync } from "./complete.ts";

export type {
  FigArg,
  FigBaseSuggestion,
  FigCache,
  FigExecuteCommandFunction,
  FigExecuteCommandInput,
  FigExecuteCommandOutput,
  FigFilterStrategy,
  FigGenerator,
  FigGeneratorContext,
  FigLoadSpec,
  FigOption,
  FigParserDirectives,
  FigQueryTerm,
  FigScript,
  FigShellContext,
  FigSingleOrArray,
  FigSpec,
  FigSpecLocation,
  FigSubcommand,
  FigSuggestion,
  FigSuggestionType,
  FigTemplate,
  FigTemplateString,
  FigTemplateSuggestion,
  FigTemplateSuggestionContext,
  FigTrigger,
} from "./figTypes.ts";

export { type MatchScore, type RawCandidate, rankSuggestions, scoreMatch } from "./rank.ts";

export {
  createSpecRegistry,
  defaultRegistry,
  getCachedSpec,
  hasSpec,
  listCommands,
  materializeSpec,
  preloadSpec,
} from "./registry.ts";

export {
  type ActiveArgTarget,
  type ResolutionState,
  resolveSpecAsync,
  resolveSpecSync,
} from "./resolver.ts";

export { tokenize } from "./tokenizer.ts";

export type {
  CompletionContext,
  EnvAssignment,
  GeneratorRequest,
  GeneratorResult,
  QuoteKind,
  RunGenerator,
  ShellKind,
  SpecRegistry,
  Suggestion,
  SuggestionKind,
  SyncCompletionContext,
  Token,
  TokenizedCommand,
} from "./types.ts";
