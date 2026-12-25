import type { FigSpec, FigSubcommand } from "./figTypes.ts";

/** Quote state active at the end of a scanned shell token. */
export type QuoteKind = "'" | '"' | null;

/** Where the cursor is: outside `` `...` ``, inside it, or somewhere the shells may disagree about. */
export type ShellSubstitution = "none" | "backticks" | "unsure";

/** One parsed shell token with its raw slice and character offsets in the input line. */
export interface Token {
  readonly value: string;
  readonly raw: string;
  readonly start: number;
  readonly end: number;
  readonly quote: QuoteKind;
  readonly hasQuotedEquals?: boolean;
  /** Raw token characters after the cursor when the cursor sits mid-token. */
  readonly rawSuffix?: string;
}

/** A leading `NAME=value` environment assignment before the command word. */
export interface EnvAssignment {
  readonly name: string;
  readonly value: string;
  readonly raw: string;
  readonly start: number;
  readonly end: number;
}

/** Result of tokenizing the active command segment up to the cursor. */
export interface TokenizedCommand {
  /** Basename of the active command (e.g. `git` for `/usr/bin/git`), or `null` when empty. */
  readonly command: string | null;
  /** Unescaped token values for the active command, including the token under the cursor. */
  readonly tokens: ReadonlyArray<string>;
  /** Detailed token metadata parallel to `tokens`. */
  readonly tokenDetails: ReadonlyArray<Token>;
  /** Index of the token under the cursor within `tokens`. */
  readonly currentTokenIndex: number;
  /** The token currently under the cursor (empty token after trailing whitespace). */
  readonly currentToken: Token;
  /** Leading `VAR=value` assignments preceding the active command. */
  readonly envAssignments: ReadonlyArray<EnvAssignment>;
  /** Character offset in the input line where the active command segment begins. */
  readonly segmentStart: number;
  /** True when the cursor is still on the command word itself (index 0). */
  readonly atCommandPosition: boolean;
  /** True when the cursor is awaiting or editing a redirection target (e.g. `>out`). */
  readonly atRedirectOperand?: boolean;
  /** Whether the cursor is inside an open `` `...` `` command substitution. */
  readonly substitution: ShellSubstitution;
}

/** Request passed to `runGenerator`, mirroring `terminal.completionGenerate` in `@polaris/protocol`. */
export interface GeneratorRequest {
  readonly terminalId?: string;
  readonly cwd: string;
  /** Executable + arguments array, or shell source from a bundled spec. */
  readonly script: ReadonlyArray<string> | string;
  readonly timeoutMs?: number;
  readonly cacheKey?: string;
}

/** Result returned by `runGenerator`, mirroring `terminal.completionGenerate`'s success payload. */
export interface GeneratorResult {
  readonly stdout: string;
  readonly exitCode: number;
  readonly truncated: boolean;
  readonly cached: boolean;
}

/** Injected Host-side generator runner (wired to the Daemon RPC in the Desktop App). */
export type RunGenerator = (request: GeneratorRequest) => Promise<GeneratorResult>;

/** Category of a Command Completion suggestion. */
export type SuggestionKind =
  | "subcommand"
  | "option"
  | "arg"
  | "file"
  | "folder"
  | "special"
  | "shortcut";

/** One ranked Command Completion suggestion ready for the Terminal popup. */
export interface Suggestion {
  readonly name: string;
  readonly displayName: string;
  readonly insertValue: string;
  readonly description?: string;
  readonly kind: SuggestionKind;
  readonly priority: number;
  readonly score: number;
  readonly isDangerous?: boolean;
  readonly deprecated?: boolean;
  /** Inclusive start offset in the input line that accepting this suggestion replaces. */
  readonly replaceStart: number;
  /** Exclusive end offset in the input line that accepting this suggestion replaces. */
  readonly replaceEnd: number;
  /** Character positions in `displayName` matched by the query, for highlight rendering. */
  readonly matchIndices?: ReadonlyArray<number>;
}

/** Registry interface for lazy per-command spec loading and synchronous cache lookups. */
export interface SpecRegistry {
  readonly has: (command: string) => boolean;
  readonly list: () => ReadonlyArray<string>;
  readonly getCached: (command: string) => FigSubcommand | null;
  readonly load: (command: string) => Promise<FigSubcommand | null>;
  readonly register: (command: string, spec: FigSpec) => void;
}

/** Context for the full async `complete(line, cursor, ctx)` entry point. */
export interface CompletionContext {
  readonly cwd: string;
  readonly terminalId?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly currentProcess?: string;
  readonly runGenerator?: RunGenerator;
  readonly registry?: SpecRegistry;
  readonly signal?: AbortSignal;
  readonly maxSuggestions?: number;
}

/** Context for the synchronous `completeSync(line, cursor, ctx)` fast path. */
export interface SyncCompletionContext {
  readonly registry?: SpecRegistry;
  readonly spec?: FigSubcommand;
  readonly maxSuggestions?: number;
}
