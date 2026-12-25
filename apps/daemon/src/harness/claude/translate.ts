/**
 * Translates Agent SDK messages into normalized `HarnessEvent`s and `TurnItem`s.
 *
 * Stateful but free of effects, so it is unit-testable on recorded messages.
 * Turn accounting (which `result` ends which Turn) lives in the session, not here.
 *
 * A tool call is live progress (`ItemUpdated`, `running`) when its `tool_use`
 * block arrives, and one `ItemCompleted` with the final status when its
 * `tool_result` does. TodoWrite updates the Turn's plan live the same way; the
 * plan is completed once, with its last state, when the Turn ends.
 *
 * A thinking block is live progress from its stream start, and completes with
 * the times it started and stopped streaming. Each main-scope assistant
 * message reports how full the context window is (`ContextUsed`).
 */
import type {
  SDKAssistantMessage,
  SDKMessage,
  SDKPartialAssistantMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { type ReplyStats, SubagentId, type TurnId, TurnItem } from "@polaris/protocol";
import { Option, Predicate } from "effect";
import { ClaudeBackgroundTasks } from "./backgroundTasks.ts";
import { type CommandChanges, CommandChangeJoin, commandChangeFields } from "./commandChanges.ts";
import { type CommandStart, CommandStarts } from "./commandStarts.ts";
import { FILE_TOOLS, FileToolStreams, fileChangeItem } from "./fileChange.ts";
import type { Previous, ReadPrevious } from "./readPrevious.ts";

/** A Write's old file, read off the event loop, and where its patched item goes. */
export interface FileReads {
  readonly readPrevious: ReadPrevious;
  readonly emit: (events: ReadonlyArray<HarnessEvent>) => void;
}

import { ReplyTimer } from "./replyStats.ts";
import { sentCommandFields, SentCommands } from "./sentCommands.ts";
import { toolIdentity } from "./toolIdentity.ts";
import { computerUseCallOf, DESKTOP_MCP_NAME } from "../desktop/metadata.ts";
import { type ContextBreakdown, HarnessEvent } from "../HarnessDriver.ts";
import {
  type AssistantBlock,
  decodeAssistantContent,
  decodeTodos,
  decodeToolResultContent,
  decodeToolResults,
  present,
  type ToolPayload,
  type ToolFields,
  type ToolResult,
  toolFields,
} from "./payloads.ts";

type ToolStatus = "running" | "completed" | "failed" | "declined";

const {
  ContextUsed,
  CursorAssigned,
  ItemCompleted,
  ItemDelta,
  ItemUpdated,
  SubagentEnded,
  SubagentStarted,
} = HarnessEvent;

/** Where an item belongs: the Turn, or one of its Subagents. */
interface Scope {
  readonly turnId: TurnId;
  readonly subagentId: SubagentId | null;
}

/** An item event's `turnId`, and its `subagentId` when it is a Subagent's. */
const scoped = (scope: Scope) =>
  scope.subagentId === null
    ? { turnId: scope.turnId }
    : { turnId: scope.turnId, subagentId: scope.subagentId };

/** The key of a scope's live plan: its Turn's, or its Subagent's own. */
const planKey = (scope: Scope): string => scope.subagentId ?? scope.turnId;

/** A reply block, kept to complete again with its model call's stats. */
interface Reply {
  readonly scope: Scope;
  readonly id: string;
  readonly text: string;
}

const replyCompleted = (reply: Reply, stats: ReplyStats | null): HarnessEvent =>
  ItemCompleted({
    ...scoped(reply.scope),
    item: TurnItem.cases.AssistantMessage.make({ id: reply.id, text: reply.text, stats }),
  });

/** The tool that spawns a Subagent: `Agent`, called `Task` before Claude Code 2.1. */
const SPAWNS_SUBAGENT = new Set(["Agent", "Task"]);

type BlockDelta = Extract<
  SDKPartialAssistantMessage["event"],
  { readonly type: "content_block_delta" }
>["delta"];

/** A streamed text or thinking chunk; null for other deltas (tool input JSON, signatures). */
const deltaText = (delta: BlockDelta): string | null => {
  switch (delta.type) {
    case "text_delta":
      return delta.text;
    case "thinking_delta":
      return delta.thinking;
    default:
      return null;
  }
};

/** Text of a `tool_result` content (a string or an array of content blocks). */
export const toolResultText = (content: ToolPayload): string =>
  Option.match(decodeToolResultContent(content), {
    onNone: () => "",
    onSome: (decoded) =>
      Predicate.isString(decoded)
        ? decoded
        : present(decoded)
            .map((block) => block.text)
            .join("\n"),
  });

const PLAN_STATUS = {
  pending: "pending",
  in_progress: "in-progress",
  completed: "completed",
} as const;

export const planSteps = (input: ToolPayload) =>
  Option.match(decodeTodos(input), {
    onNone: () => [],
    onSome: ({ todos }) =>
      present(todos).map((todo) => ({
        text: todo.content,
        status: PLAN_STATUS[todo.status],
        detail: todo.activeForm === todo.content ? null : todo.activeForm,
      })),
  });

/** The live plan of a Turn (or of a Subagent: its key), from a TodoWrite call's input. */
export const planItem = (key: string, input: ToolPayload): TurnItem =>
  TurnItem.cases.Plan.make({ id: `plan:${key}`, steps: planSteps(input), explanation: null });

type MessageUsage = SDKAssistantMessage["message"]["usage"];

/** The tokens one model call carried: its whole prompt (cached or not) and its output. */
const contextTokens = (usage: MessageUsage): number =>
  usage.input_tokens +
  (usage.cache_creation_input_tokens ?? 0) +
  (usage.cache_read_input_tokens ?? 0) +
  usage.output_tokens;

/** One tool call, in any state. */
export interface ToolCall {
  readonly id: string;
  readonly name: string;
  readonly input: ToolPayload;
  readonly cwd: string;
  /** Where a Bash call started, resolved then; null while that isn't known (ADR 0011). */
  readonly realCwd?: string | null;
  readonly status: ToolStatus;
  readonly resultText: string | null;
  /** The structured `tool_use_result`, when the SDK attached one. */
  readonly structured: ToolPayload;
  /** A Write's file as it was before the call, when the Daemon read it. */
  readonly previous?: Previous;
  /** A Bash call's command as Claude sent it, when Claude Code reported it shortened. */
  readonly sentCommand?: string | undefined;
  /** What a Bash call changed in the working tree, when the Daemon snapshotted around it. */
  readonly changes?: CommandChanges;
}

/** Claude Code reports a non-zero exit only as an error result, without the code, so only a
 *  foreground Bash result that finished cleanly reads as exit 0; anything else has none. */
const commandExitCode = (call: ToolCall, result: ToolFields): number | null => {
  const foreground = result.backgroundTaskId === null && !toolFields(call.input).run_in_background;
  const bashResult = result.stdout !== null || result.stderr !== null;
  const clean = !result.interrupted && result.returnCodeInterpretation === null;

  return call.status === "completed" && bashResult && foreground && clean ? 0 : null;
};

const commandItem = (call: ToolCall): TurnItem => {
  const result = toolFields(call.structured);
  const streams = [result.stdout, result.stderr];

  const output =
    result.stdout !== null || result.stderr !== null
      ? streams.flatMap((text) => (text ? [text] : [])).join("\n")
      : (call.resultText ?? "");

  return TurnItem.cases.CommandExecution.make({
    id: call.id,
    command: toolFields(call.input).command ?? "",
    cwd: call.cwd,
    ...(call.realCwd !== undefined && { realCwd: call.realCwd }),
    output,
    exitCode: commandExitCode(call, result),
    status: call.status,
    backgroundTaskId: result.backgroundTaskId,
    ...sentCommandFields(call.sentCommand),
    ...commandChangeFields(call.changes),
  });
};

/** Build the `TurnItem` for one tool call, in any state. */
export const toolItem = (call: ToolCall): TurnItem => {
  if (call.name === "Bash") return commandItem(call);

  if (FILE_TOOLS.has(call.name)) return fileChangeItem(call);

  const identity = toolIdentity(call.name);
  const output = call.status === "running" ? null : (call.structured ?? call.resultText);

  return TurnItem.cases.ToolCall.make({
    id: call.id,
    name: call.name,
    ...identity,
    computerUse: identity.mcp?.server === DESKTOP_MCP_NAME ? computerUseCallOf(output) : null,
    input: call.input,
    output,
    status: call.status,
  });
};

interface OpenTool {
  readonly name: string;
  readonly input: ToolPayload;
  readonly scope: Scope;
  readonly previous?: Previous;
}

/** A Subagent Claude Code is running: where it belongs, and whether it runs in the background. */
interface OpenSubagent {
  readonly turnId: TurnId;
  readonly background: boolean;
  /** Claude Code's task id, which `stopTask` takes. */
  readonly taskId: string;
  report: string | null;
}

export class ClaudeTranslator {
  private cursor: string | null;
  private turnId: TurnId | null = null;
  /** Message id of the stream currently being delivered, per scope (`""` for the Turn's own). */
  private readonly streamMessageIds = new Map<string, string>();
  /** Per assistant message id: how many blocks were delivered, and which SDK message positions. */
  private readonly delivered = new Map<string, { count: number; readonly seen: Set<string> }>();
  private readonly tools = new Map<string, OpenTool>();
  /** Tool calls whose result came: a replayed `tool_use` for one must not reopen it. */
  private readonly finished = new Set<string>();
  private readonly declined = new Set<string>();
  /** The latest TodoWrite plan of each Turn or Subagent (`planKey`), completed when it ends. */
  private readonly plans = new Map<string, { readonly scope: Scope; readonly item: TurnItem }>();
  /** Subagents by the id of the tool call that spawned them. */
  private readonly subagents = new Map<string, OpenSubagent>();
  private readonly backgroundTasks = new ClaudeBackgroundTasks();
  /** When each thinking block still open started and (once its stream stopped) ended. */
  private readonly thinking = new Map<string, { startedAt: string; endedAt: string | null }>();
  /** The Model's context window, once Claude Code has said; and the last usage reported. */
  private contextWindow: number | null = null;
  private contextUsed: number | null = null;
  private readonly replies = new ReplyTimer<Reply>();
  private readonly fileStreams = new FileToolStreams();
  private readonly sentCommands = new SentCommands();
  private readonly commandChanges = new CommandChangeJoin<{ scope: Scope; call: ToolCall }>();
  private readonly starts: CommandStarts;
  private commandTurn = new AbortController();

  constructor(
    cwd: string,
    cursor: string | null = null,
    private readonly now: () => string = () => new Date().toISOString(),
    /** Reads a file before a Write overwrites it, and emits the patched item it gives. */
    private readonly files: FileReads | null = null
  ) {
    this.cursor = cursor;
    this.starts = new CommandStarts(cwd);
  }

  /**
   * Claude Code's own count (`getContextUsage`, or a result's `modelUsage`):
   * it sets the window later reports use, and is reported itself.
   */
  onContextUsage(
    usedTokens: number | null,
    windowTokens: number | null,
    breakdown?: ContextBreakdown,
    compacted?: {
      readonly trigger: "auto" | "manual";
      readonly beforeTokens: number;
      readonly afterTokens: number | null;
    }
  ): HarnessEvent[] {
    if (windowTokens !== null && windowTokens > 0) this.contextWindow = windowTokens;
    const used = usedTokens ?? this.contextUsed;

    if (used === null) return [];
    this.contextUsed = used;

    return [
      ContextUsed({ usedTokens: used, windowTokens: this.contextWindow, breakdown, compacted }),
    ];
  }

  get sessionCursor(): string | null {
    return this.cursor;
  }

  /** Reports consumed by the next parent model call. */
  /** The task id of a Subagent still running, for `stopTask`; undefined once it ended. */
  subagentTask(subagentId: string): string | undefined {
    return this.subagents.get(subagentId)?.taskId;
  }

  takeReports() {
    return this.backgroundTasks.takeReports();
  }

  beginTurn(turnId: TurnId): void {
    this.turnId = turnId;
    this.replies.requested("", this.nowMs());
  }

  private nowMs(): number {
    return Date.parse(this.now());
  }

  endTurn(status: "completed" | "interrupted" | "failed" = "completed"): void {
    this.turnId = null;
    this.commandChanges.endTurn();

    if (status !== "completed") {
      this.commandTurn.abort();
      this.commandTurn = new AbortController();
    }

    this.streamMessageIds.delete("");

    // A background Subagent may still be delivering blocks.
    if (this.subagents.size === 0) {
      this.delivered.clear();
      this.finished.clear();
      this.sentCommands.clear();
    }
  }

  /** A permission request's Turn, and the Subagent whose call it is once its `tool_use` was seen. */
  approvalScope(turnId: TurnId, toolUseId: string) {
    return scoped({ turnId, subagentId: this.tools.get(toolUseId)?.scope.subagentId ?? null });
  }

  /** The user (or an interrupt) declined this tool call; its result reads as `declined`. */
  markDeclined(toolUseId: string): void {
    this.declined.add(toolUseId);
  }

  /**
   * At Turn end: items still open (e.g. interrupted mid-tool) complete as failed or
   * declined, and the Turn's plan completes with its last state.
   */
  closeOpenTools(turnId: TurnId, status: "failed" | "declined"): HarnessEvent[] {
    return this.closeScope({ turnId, subagentId: null }, status);
  }

  /** What a Turn or Subagent left open completes: its plan, and its tool calls as `status`. */
  private closeScope(scope: Scope, status: "failed" | "declined"): HarnessEvent[] {
    const events: HarnessEvent[] = [];
    const plan = this.plans.get(planKey(scope));

    if (plan !== undefined) {
      this.plans.delete(planKey(scope));
      events.push(ItemCompleted({ ...scoped(scope), item: plan.item }));
    }

    for (const [id, tool] of this.tools) {
      if (tool.scope.turnId !== scope.turnId || tool.scope.subagentId !== scope.subagentId) {
        continue;
      }

      this.tools.delete(id);
      this.finished.add(id);

      if (tool.name === "TodoWrite") continue;
      events.push(
        ItemCompleted({
          ...scoped(scope),
          item: toolItem({
            id,
            name: tool.name,
            input: tool.input,
            ...this.starts.take(id),
            status,
            resultText: null,
            structured: null,
            previous: tool.previous,
            sentCommand: this.sentCommands.take(id, toolFields(tool.input).command),
          }),
        })
      );
    }

    return events;
  }

  onMessage(message: SDKMessage): HarnessEvent[] {
    switch (message.type) {
      case "system":
        return this.onSystem(message);
      case "stream_event":
        return this.withScope(message.parent_tool_use_id, (scope) =>
          this.onStreamEvent(scope, message.event)
        );
      case "assistant":
        return this.withScope(message.parent_tool_use_id, (scope) =>
          this.onAssistant(scope, message.message, message.uuid)
        );
      case "user":
        // Tool results read their scope from the tool call they answer.
        return ("isReplay" in message && message.isReplay) ||
          (message.parent_tool_use_id !== null && !this.subagents.has(message.parent_tool_use_id))
          ? []
          : this.onUser(message.message.content, message.tool_use_result);
      default:
        return [];
    }
  }

  /**
   * The scope of a frame: the Turn in flight for the Turn's own frames, the
   * Subagent's for frames with its `parent_tool_use_id`; none for others.
   */
  private withScope(parent: string | null, f: (scope: Scope) => HarnessEvent[]): HarnessEvent[] {
    if (parent === null)
      return this.turnId === null ? [] : f({ turnId: this.turnId, subagentId: null });
    const subagent = this.subagents.get(parent);

    return subagent === undefined
      ? []
      : f({ turnId: subagent.turnId, subagentId: SubagentId.make(parent) });
  }

  private onSystem(message: Extract<SDKMessage, { type: "system" }>): HarnessEvent[] {
    if (message.subtype === "init") {
      if (message.session_id === this.cursor) return [];
      this.cursor = message.session_id;

      return [CursorAssigned({ cursor: message.session_id })];
    }

    if (message.subtype === "background_tasks_changed")
      return this.backgroundTasks.onMessage(message);

    if (message.subtype === "task_updated") return this.backgroundTasks.onMessage(message);

    if (message.subtype === "task_started")
      return [...this.backgroundTasks.onMessage(message), ...this.onTaskStarted(message)];

    if (message.subtype === "compact_boundary") {
      const { trigger, pre_tokens: before, post_tokens: after } = message.compact_metadata;

      return this.onContextUsage(after ?? null, null, undefined, {
        trigger,
        beforeTokens: before,
        afterTokens: after ?? null,
      });
    }

    return message.subtype === "task_notification"
      ? [...this.backgroundTasks.onMessage(message), ...this.onTaskNotification(message)]
      : [];
  }

  /** A Subagent starts: only one an Agent tool call spawned in the Turn in flight. */
  private onTaskStarted(message: Extract<SDKMessage, { subtype: "task_started" }>): HarnessEvent[] {
    const toolUseId = message.tool_use_id;
    const tool = toolUseId === undefined ? undefined : this.tools.get(toolUseId);

    if (toolUseId === undefined || tool === undefined || !SPAWNS_SUBAGENT.has(tool.name)) return [];

    if (tool.scope.subagentId !== null || this.subagents.has(toolUseId)) return [];
    this.subagents.set(toolUseId, {
      turnId: tool.scope.turnId,
      background: message.is_backgrounded === true,
      taskId: message.task_id,
      report: null,
    });
    this.replies.requested(toolUseId, this.nowMs());
    const input = toolFields(tool.input);

    return [
      SubagentStarted({
        turnId: tool.scope.turnId,
        subagentId: SubagentId.make(toolUseId),
        parentItemId: toolUseId,
        title: message.description,
        agent: message.subagent_type ?? input.subagent_type,
        model: input.model,
        background: message.is_backgrounded === true,
      }),
    ];
  }

  private onTaskNotification(
    message: Extract<SDKMessage, { subtype: "task_notification" }>
  ): HarnessEvent[] {
    const toolUseId = message.tool_use_id;

    if (toolUseId === undefined) return [];

    const subagent = this.subagents.get(toolUseId);

    return this.endSubagent(
      toolUseId,
      message.status === "stopped" ? "interrupted" : message.status,
      subagent?.report ?? message.summary
    );
  }

  /** A Subagent ends: its open items close, then `SubagentEnded`. */
  private endSubagent(
    toolUseId: string,
    status: "completed" | "failed" | "interrupted",
    report?: string | null
  ): HarnessEvent[] {
    const subagent = this.subagents.get(toolUseId);

    if (subagent === undefined) return [];
    this.subagents.delete(toolUseId);
    const subagentId = SubagentId.make(toolUseId);
    const scope = { turnId: subagent.turnId, subagentId };

    return [
      ...this.closeScope(scope, status === "completed" ? "failed" : "declined"),
      SubagentEnded({ subagentId, status, report: report ?? subagent.report }),
    ];
  }

  /** Runs once per streamed chunk; the SDK types these events, so they need no parsing. */
  private onStreamEvent(scope: Scope, event: SDKPartialAssistantMessage["event"]): HarnessEvent[] {
    const key = scope.subagentId ?? "";

    if (event.type === "message_start") {
      this.streamMessageIds.set(key, event.message.id);
      this.replies.started(key, event.message.id, this.nowMs());

      return [];
    }

    const messageId = this.streamMessageIds.get(key);

    if (messageId === undefined) return [];

    const block = `${messageId}:${"index" in event ? event.index : ""}`;
    this.sentCommands.onEvent(block, event);
    const writing = this.fileStreams.onEvent(block, event);

    if (writing !== null) return [ItemUpdated({ ...scoped(scope), item: writing })];

    switch (event.type) {
      case "content_block_start":
        return event.content_block.type === "thinking"
          ? this.startThinking(scope, `${messageId}:${event.index}`)
          : [];
      case "content_block_stop": {
        const open = this.thinking.get(`${messageId}:${event.index}`);

        if (open !== undefined) open.endedAt = this.now();

        return [];
      }

      case "content_block_delta": {
        const text = deltaText(event.delta);
        const itemId = `${messageId}:${event.index}`;

        return text === null || text === ""
          ? []
          : [ItemDelta({ ...scoped(scope), itemId, field: "text", text })];
      }

      case "message_delta": {
        const ended = this.replies.ended(key, event.usage.output_tokens, this.nowMs());

        return ended === null ? [] : [replyCompleted(ended.reply, ended.stats)];
      }

      default:
        return [];
    }
  }

  /** A thinking block starts streaming: it shows live, timed from now. */
  private startThinking(scope: Scope, id: string): HarnessEvent[] {
    const startedAt = this.now();
    this.thinking.set(id, { startedAt, endedAt: null });
    const item = TurnItem.cases.Reasoning.make({ id, text: "", startedAt, endedAt: null });

    return [ItemUpdated({ ...scoped(scope), item })];
  }

  /** A thinking block's final item, with its times when its stream was seen. */
  private thinkingItem(scope: Scope, id: string, text: string): HarnessEvent[] {
    const open = this.thinking.get(id);
    this.thinking.delete(id);

    // Nothing streamed and nothing to show: there is no row to keep.
    if (open === undefined && text === "") return [];
    const startedAt = open?.startedAt ?? null;
    const endedAt = open === undefined ? null : (open.endedAt ?? this.now());
    const item = TurnItem.cases.Reasoning.make({ id, text, startedAt, endedAt });

    return [ItemCompleted({ ...scoped(scope), item })];
  }

  private onAssistant(
    scope: Scope,
    message: SDKAssistantMessage["message"],
    uuid: string | undefined
  ): HarnessEvent[] {
    const blocks = decodeAssistantContent(message.content);
    const usage = scope.subagentId === null ? this.onMessageUsage(message.usage) : [];

    if (Option.isNone(blocks)) return usage;

    const messageId = message.id;
    const delivered = this.delivered.get(messageId) ?? { count: 0, seen: new Set<string>() };
    this.delivered.set(messageId, delivered);

    return blocks.value
      .flatMap((block, position) => {
        // Blocks of one message arrive in order, so the running count is the block's index, the id
        // its stream deltas used. The same SDK message (by uuid) delivered again is dropped.
        const identity = uuid === undefined ? null : `${uuid}:${position}`;

        if (identity !== null && delivered.seen.has(identity)) return [];

        if (identity !== null) delivered.seen.add(identity);
        const index = delivered.count++;

        return block === null
          ? []
          : this.onAssistantBlock(scope, { messageId, id: `${messageId}:${index}` }, block);
      })
      .concat(usage);
  }

  /** The Turn's own model call: how full the context is now, when that changed. */
  private onMessageUsage(usage: MessageUsage | undefined): HarnessEvent[] {
    if (usage === undefined) return [];
    const used = contextTokens(usage);

    return used === 0 || used === this.contextUsed ? [] : this.onContextUsage(used, null);
  }

  private onAssistantBlock(
    scope: Scope,
    { messageId, id }: { readonly messageId: string; readonly id: string },
    block: AssistantBlock
  ): HarnessEvent[] {
    switch (block.type) {
      case "text": {
        if (block.text === "") return [];
        const reply = { scope, id, text: block.text };
        const stats = this.replies.reply(scope.subagentId ?? "", messageId, reply);

        return [replyCompleted(reply, stats)];
      }

      case "thinking":
        return this.thinkingItem(scope, id, block.thinking);
      case "tool_use":
        return this.onToolUse(scope, block.id, block.name ?? "unknown", block.input);
    }
  }

  private onToolUse(scope: Scope, id: string, name: string, input: ToolPayload): HarnessEvent[] {
    if (this.finished.has(id)) return [];
    const open = this.tools.get(id);
    this.tools.set(id, { name, input, scope, previous: open?.previous });
    const path = name === "Write" && open === undefined ? toolFields(input).file_path : null;

    if (path !== null && this.files !== null) {
      const { readPrevious, emit } = this.files;
      void readPrevious(path).then((previous) => emit(this.onPrevious(id, previous)));
    }

    if (name === "SubagentHandback" && scope.subagentId !== null) {
      const subagent = this.subagents.get(scope.subagentId);

      if (subagent !== undefined) subagent.report = toolFields(input).message;
    }

    if (name === "TodoWrite") {
      const plan = planItem(planKey(scope), input);
      this.plans.set(planKey(scope), { scope, item: plan });

      return [ItemUpdated({ ...scoped(scope), item: plan })];
    }

    return [
      ItemUpdated({
        ...scoped(scope),
        item: this.runningItem(id, { name, input }),
      }),
    ];
  }

  /** A call's row while it runs, with where it started and what was sent as far as is known. */
  private runningItem(
    id: string,
    { name, input, previous }: Pick<OpenTool, "name" | "input" | "previous">
  ): TurnItem {
    return toolItem({
      id,
      name,
      input,
      ...this.starts.of(id),
      status: "running",
      resultText: null,
      structured: null,
      ...(previous !== undefined && { previous }),
      sentCommand: this.sentCommands.of(id, toolFields(input).command),
    });
  }

  /**
   * A Write's file as it was, once read: the running item again, with its patch. Text equal
   * to the input means Claude Code already wrote it, so it says nothing about the old file.
   */
  onPrevious(id: string, previous: Previous): HarnessEvent[] {
    const tool = this.tools.get(id);

    if (tool === undefined || previous === undefined || !this.live(tool.scope)) return [];

    if (previous === toolFields(tool.input).content) return [];
    this.tools.set(id, { ...tool, previous });

    const item = this.runningItem(id, { ...tool, previous });

    return [ItemUpdated({ ...scoped(tool.scope), item })];
  }

  /** Whether a scope still takes items: its Turn is in flight, or its Subagent still runs. */
  private live(scope: Scope): boolean {
    return scope.subagentId === null
      ? this.turnId === scope.turnId
      : this.subagents.has(scope.subagentId);
  }

  /** A Bash call is about to run there; its hook can come before its `tool_use` or after it. */
  onCommandStart(id: string, start: CommandStart): HarnessEvent[] {
    if (this.finished.has(id)) return [];
    this.starts.started(id, start);
    const tool = this.tools.get(id);

    if (tool === undefined || tool.name !== "Bash" || !this.live(tool.scope)) return [];

    return [ItemUpdated({ ...scoped(tool.scope), item: this.runningItem(id, tool) })];
  }

  /** A Bash call's working tree is being snapshotted (ADR 0117): its changes will follow. */
  trackCommand(id: string): void {
    this.commandChanges.track(id);
  }

  /** Aborts when the Turn in flight is interrupted or fails. */
  commandSignal(): AbortSignal {
    return this.commandTurn.signal;
  }

  /** A Bash call's changes, read after its result: the call completes again, with them, in its own Turn. */
  onCommandChanges(id: string, changes: CommandChanges | null): HarnessEvent[] {
    const done = this.commandChanges.onChanges(id, changes);

    if (done === null || changes === null) return [];

    return [ItemCompleted({ ...scoped(done.scope), item: toolItem({ ...done.call, changes }) })];
  }

  private onUser(
    content: SDKUserMessage["message"]["content"],
    structured: SDKUserMessage["tool_use_result"]
  ): HarnessEvent[] {
    const decoded = decodeToolResults(content);

    if (Option.isNone(decoded)) return [];
    const results = present(decoded.value);

    // The SDK attaches one structured result per message; trust it only when unambiguous.
    const only = results.length === 1 ? structured : null;

    return results.flatMap((block) => this.onToolResult(block, only));
  }

  /** One tool call's result: its final item, and the end of a foreground Subagent it ran. */
  private onToolResult(
    block: ToolResult,
    structured: SDKUserMessage["tool_use_result"]
  ): HarnessEvent[] {
    const id = block.tool_use_id;
    const tool = this.tools.get(id);

    if (!tool) return [];
    this.tools.delete(id);
    this.finished.add(id);

    if (tool.name === "TodoWrite") return [];

    const status: ToolStatus = this.declined.delete(id)
      ? "declined"
      : block.is_error === true
        ? "failed"
        : "completed";

    this.replies.requested(tool.scope.subagentId ?? "", this.nowMs());

    const call: ToolCall = {
      id,
      name: tool.name,
      input: tool.input,
      ...this.starts.take(id),
      status,
      resultText: toolResultText(block.content),
      structured,
      previous: tool.previous,
      sentCommand: this.sentCommands.take(id, toolFields(tool.input).command),
    };

    const changes =
      tool.name === "Bash"
        ? this.commandChanges.onResult(id, { scope: tool.scope, call })
        : undefined;

    const completed = ItemCompleted({
      ...scoped(tool.scope),
      item: toolItem(changes === undefined ? call : { ...call, changes }),
    });

    // A foreground Subagent ends with its Agent call; a background one with its notification.
    if (this.subagents.get(id)?.background !== false) return [completed];

    return [completed, ...this.endSubagent(id, status === "completed" ? "completed" : "failed")];
  }
}
