/**
 * `session/update` → `HarnessEvent`s for one Agent Session. ACP streams message
 * and thought text as chunks with no end marker, so a text item stays open
 * until something else happens in the Turn (a tool call, the other kind of
 * text, a new message id) or the Turn ends; then it is completed once.
 */
import { McpTool, type ToolKind, type TurnId, TurnItem } from "@polaris/protocol";
import { Option, Schema } from "effect";
import { GATEWAY_NAME, GATEWAY_TOOLS } from "../../cli/mcpGateway/file.ts";
import { HarnessEvent } from "../HarnessDriver.ts";
import { type FxCommandOutput, fxCommandResult } from "./fxCommandResult.ts";
import { verifiedBrowserCall } from "./browserCall.ts";
import type { AcpKind } from "./harnesses.ts";
import * as P from "./protocol.ts";
import { type CursorTodoUpdate, cursorTodoList, isCursorTodoCall } from "./cursorTodos.ts";
import { isStepsCall, stepEntries } from "./steps.ts";

type ToolItemStatus = "running" | "completed" | "failed" | "declined";

interface TextSegment {
  readonly kind: "text" | "reasoning";
  readonly id: string;
  readonly messageId: string | null;
  readonly startedAt: string;
  text: string;
}

interface ToolCallState {
  readonly announcement?: P.ToolCallFields | undefined;
  fields: P.ToolCallFields;
  declined: boolean;
}

interface TrackedToolCall extends ToolCallState {
  readonly cursorTodo: boolean;
  /** Its `ItemUpdated` went out, so the Turn's end must complete it. */
  shown: boolean;
  /** Its `ItemCompleted` went out: later updates for it are replays. */
  done: boolean;
}

interface CommandSource {
  readonly harness?: AcpKind;
  readonly injected?: ReadonlySet<string>;
  readonly fxOutput?: FxCommandOutput | undefined;
}

export interface TranslatorHooks extends CommandSource {
  readonly emit: (event: HarnessEvent) => void;
  readonly onModeChanged: (modeId: string) => void;
  readonly onConfigOptions: (options: ReadonlyArray<P.ConfigOption>) => void;
}

const { ItemDelta, ItemUpdated, ItemCompleted } = HarnessEvent;

const blockText = (block: P.ContentBlock): string =>
  block.type === "text" && "text" in block ? block.text : "";

const toolStatus = (state: ToolCallState): ToolItemStatus => {
  if (state.declined) return "declined";

  if (state.fields.status === "completed") return "completed";

  return state.fields.status === "failed" ? "failed" : "running";
};

const contentText = (content: P.ToolCallFields["content"]): string =>
  (content ?? [])
    .map((c) => (c.type === "content" ? blockText(c.content) : ""))
    .filter((text) => text !== "")
    .join("\n");

const fileChanges = (fields: P.ToolCallFields) => {
  const deleting = fields.kind === "delete";

  const diffs = (fields.content ?? []).flatMap((c) =>
    c.type === "diff"
      ? [
          {
            path: c.path,
            kind: deleting ? "delete" : c.oldText == null ? "add" : "modify",
          } as const,
        ]
      : []
  );

  if (diffs.length > 0) return diffs;

  return (fields.locations ?? []).map(
    (location) => ({ path: location.path, kind: deleting ? "delete" : "modify" }) as const
  );
};

/** ACP's kinds that a Tool Run counts; commands and edits become their own items first. */
const TOOL_KINDS = new Map<P.ToolKind, ToolKind>([
  ["read", "read"],
  ["search", "search"],
  ["fetch", "fetch"],
]);

const fxExitCode = (
  result: NonNullable<ReturnType<typeof fxCommandResult>>,
  replay: string | null
) => {
  const { exit_code, signal, timed_out } = result.result;

  if (timed_out || signal !== null) return null;

  if (exit_code === 0 && result.backgroundTaskId !== null && replay === null) return null;

  return exit_code;
};

const commandItem = (
  fields: P.ToolCallFields,
  status: ToolItemStatus,
  cwd: string,
  source: CommandSource
) => {
  const fx = source.harness === "fx";

  const native =
    fx && (status === "completed" || status === "failed") ? fxCommandResult(fields) : null;

  const result = native?.result;

  const replay =
    native !== null && native.backgroundTaskId !== null
      ? (source.fxOutput?.(native.result) ?? null)
      : null;

  const item = {
    id: fields.toolCallId,
    command:
      result?.command ?? P.shellCommand(fields) ?? (fields.title || fields.name || "command"),
    cwd: result?.cwd ?? cwd,
    output: replay ?? contentText(fields.content),
    backgroundTaskId: native?.backgroundTaskId ?? null,
    exitCode: fx ? (native === null ? null : fxExitCode(native, replay)) : P.exitCode(fields),
    status,
  };

  return TurnItem.cases.CommandExecution.make(
    fx ? { ...item, processFinished: native !== null } : item
  );
};

const decodeAntigravityGateway = Schema.decodeUnknownOption(
  Schema.Struct({
    ServerName: Schema.Literal(GATEWAY_NAME),
    ToolName: Schema.Literal(GATEWAY_TOOLS.call),
    Arguments: Schema.Record(Schema.String, Schema.Json),
  })
);

// agy 1.5.27 labels this MCP call as `execute` (testing/antigravity-1.5.27-call.json, ENG-1378).
const antigravityGateway = (fields: P.ToolCallFields, harness: AcpKind | undefined) =>
  harness === "antigravity" && fields.name === "call_mcp_tool" && fields.kind === "execute"
    ? Option.getOrNull(decodeAntigravityGateway(fields.rawInput))
    : null;

/** A tool call as the `TurnItem` it reads best as. */
export const toolCallItem = (
  state: ToolCallState,
  cwd: string,
  source: CommandSource = {}
): TurnItem => {
  const { fields } = state;
  const status = toolStatus(state);

  const gateway = antigravityGateway(fields, source.harness);

  if (gateway === null && fields.kind === "execute")
    return commandItem(fields, status, cwd, source);
  const changes = fields.kind === "edit" || fields.kind === "delete" || fields.kind === "move";

  if (changes && fileChanges(fields).length > 0)
    return TurnItem.cases.FileChange.make({
      id: fields.toolCallId,
      changes: fileChanges(fields),
      status,
    });
  const text = contentText(fields.content);

  return TurnItem.cases.ToolCall.make({
    id: fields.toolCallId,
    name: fields.name || fields.title || fields.kind || "tool",
    kind: (fields.kind && TOOL_KINDS.get(fields.kind)) ?? "other",
    title: fields.title || null,
    mcp:
      gateway === null
        ? null
        : McpTool.make({ server: gateway.ServerName, tool: gateway.ToolName }),
    input: gateway?.Arguments ?? fields.rawInput ?? null,
    ...verifiedBrowserCall(source.harness, fields, state.announcement, source.injected),
    output: fields.rawOutput ?? (text === "" ? null : text),
    status,
  });
};

const planItem = (id: string, entries: ReadonlyArray<P.PlanEntry>) =>
  TurnItem.cases.Plan.make({
    id,
    steps: entries.map((entry) => ({
      text: entry.content,
      status: entry.status === "in_progress" ? "in-progress" : entry.status,
      detail: null,
    })),
    explanation: null,
  });

/** Merges a partial tool update. fx's command result belongs to the update that reports it. */
const merge = (
  previous: P.ToolCallFields | undefined,
  update: P.ToolCallFields
): P.ToolCallFields =>
  previous === undefined
    ? update
    : {
        toolCallId: update.toolCallId,
        title: update.title ?? previous.title,
        name: update.name ?? previous.name,
        kind: update.kind ?? previous.kind,
        status: update.status ?? previous.status,
        content: update.content ?? previous.content,
        locations: update.locations ?? previous.locations,
        rawInput: update.rawInput ?? previous.rawInput,
        rawOutput: update.rawOutput ?? previous.rawOutput,
        command_result: update.command_result,
        _meta: update._meta ?? previous._meta,
      };

export interface Translator {
  /** Applies one decoded update; Turn items are dropped while no Turn is open. */
  readonly update: (turnId: TurnId | null, update: P.SessionUpdate) => void;
  /** Applies Cursor's out-of-band to-do update for an announced tool call in this Turn. */
  readonly updateCursorTodos: (turnId: TurnId, update: CursorTodoUpdate) => void;
  /** Records a tool call the agent asks permission for (it may not have been announced). */
  readonly toolCall: (turnId: TurnId, fields: P.ToolCallFields) => void;
  /** Fields received through session/update for this tool call. */
  readonly announcedToolCall: (id: string) => P.ToolCallFields | undefined;
  /** Marks a tool call the user declined. */
  readonly decline: (turnId: TurnId, toolCallId: string) => void;
  /** Completes whatever the Turn left open: its text and its plan. */
  readonly endTurn: (turnId: TurnId) => void;
}

export const newTranslator = (
  cwd: string,
  hooks: TranslatorHooks,
  now: () => string = () => new Date().toISOString()
): Translator => {
  let segment: TextSegment | null = null;
  let segments = 0;
  let errors = 0;
  let plan: ReadonlyArray<P.PlanEntry> | null = null;
  const applyCursorTodos = hooks.harness === "cursor" ? cursorTodoList() : null;

  const toolCalls = new Map<string, TrackedToolCall>();
  /** Calls of this session's ended Turns: the agent may replay them in any later Turn. */
  const endedCalls = new Set<string>();

  const closeSegment = (turnId: TurnId) => {
    if (segment === null) return;
    const { id, text, kind, startedAt } = segment;
    segment = null;
    hooks.emit(
      ItemCompleted({
        turnId,
        item:
          kind === "text"
            ? TurnItem.cases.AssistantMessage.make({ id, text })
            : TurnItem.cases.Reasoning.make({ id, text, startedAt, endedAt: now() }),
      })
    );
  };

  const chunk = (
    turnId: TurnId,
    kind: TextSegment["kind"],
    messageId: string | null,
    text: string
  ) => {
    if (segment !== null && (segment.kind !== kind || segment.messageId !== messageId))
      closeSegment(turnId);

    if (segment === null) {
      const id = `${turnId}:${kind}:${++segments}`;
      segment = { kind, id, messageId, startedAt: now(), text: "" };

      // Thinking shows live (and timed) from its first chunk.
      if (kind === "reasoning") {
        const { startedAt } = segment;
        const item = TurnItem.cases.Reasoning.make({ id, text: "", startedAt, endedAt: null });
        hooks.emit(ItemUpdated({ turnId, item }));
      }
    }

    segment.text += text;
    hooks.emit(ItemDelta({ turnId, itemId: segment.id, field: "text", text }));
  };

  const setPlan = (turnId: TurnId, entries: ReadonlyArray<P.PlanEntry>) => {
    plan = entries;
    hooks.emit(ItemUpdated({ turnId, item: planItem(`${turnId}:plan`, plan) }));
  };

  const emitToolCall = (turnId: TurnId, state: TrackedToolCall) => {
    if (state.cursorTodo || state.done) return;

    // agy's to-do tool is the Turn's plan, not a tool row.
    if (isStepsCall(state.fields)) {
      const entries = stepEntries(state.fields);

      if (!state.declined && Option.isSome(entries)) setPlan(turnId, entries.value);
      // Once it ends, a replay of it must not bring back its older steps.
      state.done = toolStatus(state) !== "running";

      return;
    }

    const item = toolCallItem(state, cwd, hooks);
    const running = toolStatus(state) === "running";
    state.shown ||= running;
    state.done = !running;
    hooks.emit(running ? ItemUpdated({ turnId, item }) : ItemCompleted({ turnId, item }));
  };

  /** A Turn's end leaves no tool row running: ACP says nothing more of them. */
  const closeToolCalls = (turnId: TurnId) => {
    for (const state of toolCalls.values()) {
      if (!state.shown || state.done) continue;
      state.fields = { ...state.fields, status: "failed" };
      emitToolCall(turnId, state);
    }
  };

  const applyToolCall = (turnId: TurnId, fields: P.ToolCallFields, announced: boolean) => {
    const previous = toolCalls.get(fields.toolCallId);

    // A replay of an ended call changes nothing, the open text included.
    if (previous?.done === true || endedCalls.has(fields.toolCallId)) return;
    closeSegment(turnId);

    const state = {
      fields: merge(previous?.fields, fields),
      announcement: announced ? merge(previous?.announcement, fields) : previous?.announcement,
      declined: previous?.declined ?? false,
      cursorTodo:
        previous?.cursorTodo === true || (applyCursorTodos !== null && isCursorTodoCall(fields)),
      shown: previous?.shown ?? false,
      done: false,
    };

    toolCalls.set(fields.toolCallId, state);
    emitToolCall(turnId, state);
  };

  const turnUpdate = (turnId: TurnId, update: P.SessionUpdate) => {
    switch (update.sessionUpdate) {
      case "agent_message_chunk":
        return chunk(turnId, "text", update.messageId ?? null, blockText(update.content));
      case "agent_thought_chunk":
        return chunk(turnId, "reasoning", update.messageId ?? null, blockText(update.content));
      case "tool_call":
      case "tool_call_update":
        return applyToolCall(turnId, update, true);
      case "plan":
        return setPlan(turnId, update.entries);
      case "notice":
        if (update.severity !== "error") return;
        closeSegment(turnId);

        return hooks.emit(
          ItemCompleted({
            turnId,
            item: TurnItem.cases.Error.make({
              id: `${turnId}:error:${++errors}`,
              message: [update.title, update.description].filter(Boolean).join(": "),
            }),
          })
        );
      default:
        return;
    }
  };

  return {
    update: (turnId, update) => {
      switch (update.sessionUpdate) {
        case "session_info_update":
          if (update.title) hooks.emit(HarnessEvent.TitleSuggested({ title: update.title }));

          return;
        case "current_mode_update":
          return hooks.onModeChanged(update.currentModeId);
        case "config_option_update":
          return hooks.onConfigOptions(update.configOptions);
        case "usage_update":
          return hooks.emit(
            HarnessEvent.ContextUsed({
              usedTokens: update.used,
              windowTokens: update.size > 0 ? update.size : null,
            })
          );
        default:
          if (turnId !== null) turnUpdate(turnId, update);
      }
    },
    updateCursorTodos: (turnId, update) => {
      const call = toolCalls.get(update.toolCallId);

      if (
        applyCursorTodos !== null &&
        call?.cursorTodo &&
        !call.declined &&
        call.announcement !== undefined
      )
        setPlan(turnId, applyCursorTodos(update));
    },
    toolCall: (turnId, fields) => {
      if (!toolCalls.has(fields.toolCallId)) applyToolCall(turnId, fields, false);
    },
    announcedToolCall: (id) => toolCalls.get(id)?.announcement,
    decline: (turnId, toolCallId) => {
      const state = toolCalls.get(toolCallId);

      if (state === undefined) return;
      state.declined = true;
      emitToolCall(turnId, state);
    },
    endTurn: (turnId) => {
      closeSegment(turnId);
      closeToolCalls(turnId);

      if (plan !== null)
        hooks.emit(ItemCompleted({ turnId, item: planItem(`${turnId}:plan`, plan) }));
      plan = null;

      for (const id of toolCalls.keys()) endedCalls.add(id);
      toolCalls.clear();
    },
  };
};
