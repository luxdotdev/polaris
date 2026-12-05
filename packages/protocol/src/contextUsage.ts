/**
 * How full an Agent Session's context window is and how a compaction went, as its Harness reports them.
 */
import { Schema } from "effect";
import { Timestamp, TurnId } from "./ids.ts";
import { optionalArray, optionalNullable } from "./models.ts";

/**
 * One row of a context breakdown. `kind`: `used` fills the window, `free` is what is
 * left, `buffer` is the compaction reserve, `deferred` is listed but outside the window.
 */
export class ContextCategory extends Schema.Class<ContextCategory>("ContextCategory")({
  name: Schema.String,
  kind: Schema.Literals(["used", "free", "buffer", "deferred"]),
  tokens: Schema.Int,
}) {}

/** An instruction file in the context window: its path, where it comes from ("Project", "User"), its size. */
export class MemoryFile extends Schema.Class<MemoryFile>("MemoryFile")({
  path: Schema.String,
  source: Schema.String,
  tokens: Schema.Int,
}) {}

/** One MCP server's tools as the Harness counts them: loaded ones sit in the window, the rest wait. */
export class McpServerUsage extends Schema.Class<McpServerUsage>("McpServerUsage")({
  name: Schema.String,
  tools: Schema.Int,
  loadedTools: Schema.Int,
  /** Its loaded tools' tokens, in the window. */
  tokens: Schema.Int,
  /** Its other tools' tokens, outside the window until the model loads them. */
  deferredTokens: Schema.Int,
}) {}

/** A skill, custom agent or similar entry the Harness lists in the window, with its size. */
export class ContextEntry extends Schema.Class<ContextEntry>("ContextEntry")({
  name: Schema.String,
  /** Where it comes from, in the Harness's words ("userSettings", "plugin"). */
  source: Schema.String,
  tokens: Schema.Int,
}) {}

/** Skills in the window: how many, their tokens, and the largest few (`top`, capped). */
export class ContextSkills extends Schema.Class<ContextSkills>("ContextSkills")({
  total: Schema.Int,
  included: Schema.Int,
  tokens: Schema.Int,
  top: Schema.Array(ContextEntry),
}) {}

/** The conversation's tokens by what carried them. */
export class MessageUsage extends Schema.Class<MessageUsage>("MessageUsage")({
  toolCalls: Schema.Int,
  toolResults: Schema.Int,
  replies: Schema.Int,
  userMessages: Schema.Int,
  /** Attachments and reminders the Harness adds to messages. */
  attachments: Schema.Int,
  /** What the Harness couldn't attribute, or redirected context. */
  other: Schema.Int,
}) {}

/**
 * How full the Agent Session's context window is, as its Harness last reported
 * it: the tokens the latest model call carried, of the window its Model has.
 */
export class ContextUsage extends Schema.Class<ContextUsage>("ContextUsage")({
  usedTokens: Schema.Int,
  /** The Model's context window; null while the Harness hasn't said. */
  windowTokens: Schema.NullOr(Schema.Int),
  /** What fills the window, by category, as the Harness counts it; empty when it gives totals only. */
  categories: optionalArray(ContextCategory),
  /** Instruction files loaded into the window (CLAUDE.md, rules), when the Harness lists them. */
  memoryFiles: optionalArray(MemoryFile),
  /** The `usedTokens` the breakdown was counted at; the total can move on before the next count. */
  categoriesTotal: optionalNullable(Schema.Int),
  /** Whether the Harness compacts on its own as the window fills; null when it doesn't say. */
  autoCompact: optionalNullable(Schema.Boolean),
  /** The used tokens at which it compacts; null when it doesn't say. */
  autoCompactAt: optionalNullable(Schema.Int),
  /** MCP servers by their tools, largest first; the servers' instructions are a category. */
  mcpServers: optionalArray(McpServerUsage),
  skills: optionalNullable(ContextSkills),
  /** Custom agents (subagent definitions) listed in the window. */
  agents: optionalArray(ContextEntry),
  messages: optionalNullable(MessageUsage),
}) {}

/** How one Harness compaction went: the tokens the window held before and after. */
export class Compaction extends Schema.Class<Compaction>("Compaction")({
  /** The Turn it happened in, when one was in flight. */
  turnId: Schema.NullOr(TurnId),
  /** `auto` when the window filled, `manual` for `/compact`; null when the Harness doesn't say. */
  trigger: Schema.NullOr(Schema.Literals(["auto", "manual"])),
  beforeTokens: Schema.NullOr(Schema.Int),
  afterTokens: Schema.NullOr(Schema.Int),
  at: Timestamp,
}) {}
