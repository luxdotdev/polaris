/**
 * `session/update` → `HarnessEvent`s for one Agent Session. ACP streams message
 * and thought text as chunks with no end marker, so a text item stays open
 * until something else happens in the Turn (a tool call, the other kind of
 * text, a new message id) or the Turn ends; then it is completed once.
 */
import { type ToolKind, type TurnId, TurnItem } from "@polaris/protocol";
import { Option } from "effect";
import { directoryFields, directoryFrom } from "../commandDirectory.ts";
import { HarnessEvent } from "../HarnessDriver.ts";
import { agyGatewayItems, agyMcpItem } from "./agyItems.ts";
import {
  type FxCommandOutput,
  fxCollects,
  fxCommandResult,
  fxResultCommand,
  fxStillRuns,
} from "./fxCommandResult.ts";
import { verifiedBrowserCall } from "./browserCall.ts";
import { fxDiagnostic } from "./fxDiagnostics.ts";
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
  /** Its items whose `ItemUpdated` went out, so its end or the Turn's must complete them. */
  readonly open: Map<string, TurnItem>;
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
  /** A notice about the Harness itself, sent as reply text. */
  readonly onDiagnostic?: (text: string) => void;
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

/** Where the call was sent; null when that isn't known. Cursor CLI's input never says. */
const sentTo = (fields: P.ToolCallFields, cwd: string, harness: AcpKind | undefined) => {
  if (harness === "fx" && fxCollects(fields)) return null;
  const given = P.givenDirectory(fields);

  if (given === undefined) return harness === "cursor" ? null : cwd;

  return given === null ? null : directoryFrom(cwd, given);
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

  const directory =
    native !== null && native.backgroundTaskId !== null
      ? { cwd: native.result.cwd }
      : directoryFields(sentTo(fields, cwd, source.harness), cwd);

  const item = {
    id: fields.toolCallId,
    command:
      result?.command ??
      (fx ? fxResultCommand(fields) : null) ??
      P.shellCommand(fields) ??
      (fields.title || fields.name || "command"),
    ...directory,
    ...(result !== undefined && { cwd: result.cwd }),
    output: replay ?? contentText(fields.content),
    backgroundTaskId: native?.backgroundTaskId ?? null,
    exitCode: fx ? (native === null ? null : fxExitCode(native, replay)) : P.exitCode(fields),
    status,
  };

  return TurnItem.cases.CommandExecution.make(
    fx ? { ...item, processFinished: !fxStillRuns(fields) } : item
  );
};

/** A tool call as the `TurnItem` it reads best as. */
export const toolCallItem = (
  state: ToolCallState,
  cwd: string,
  source: CommandSource = {}
): TurnItem => {
  const { fields } = state;
  const status = toolStatus(state);

  if (source.harness === "antigravity") {
    const mcp = agyMcpItem(fields, status, contentText(fields.content));

    if (mcp !== null) return mcp;
  }

  if (fields.kind === "execute") return commandItem(fields, status, cwd, source);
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
    mcp: null,
    input: fields.rawInput ?? null,
    ...verifiedBrowserCall(source.harness, fields, state.announcement, source.injected),
    output: fields.rawOutput ?? (text === "" ? null : text),
    status,
  });
};

/** The items a tool call shows as: one, or one per Polaris tool behind agy's gateway. */
export const toolCallItems = (
  state: ToolCallState,
  cwd: string,
  source: CommandSource = {}
): ReadonlyArray<TurnItem> => {
  const { fields } = state;

  const split =
    source.harness === "antigravity"
      ? agyGatewayItems(fields, toolStatus(state), contentText(fields.content), source.injected)
      : null;

  return split ?? [toolCallItem(state, cwd, source)];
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

  /** fx's notices never continue a reply: one whose message is already open is the agent's text. */
  const diagnosticIn = (messageId: string | null, text: string) =>
    hooks.harness === "fx" && !(segment?.kind === "text" && segment.messageId === messageId)
      ? fxDiagnostic(text)
      : null;

  const messageChunk = (turnId: TurnId, messageId: string | null, text: string) => {
    const diagnostic = diagnosticIn(messageId, text);

    if (diagnostic === null) chunk(turnId, "text", messageId, text);
    else hooks.onDiagnostic?.(diagnostic);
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

    const items = toolCallItems(state, cwd, hooks);
    const running = toolStatus(state) === "running";
    state.done = !running;

    for (const item of items) {
      if (running) state.open.set(item.id, item);
      else state.open.delete(item.id);
      hooks.emit(running ? ItemUpdated({ turnId, item }) : ItemCompleted({ turnId, item }));
    }

    if (running) return;

    // A call rewritten before it ran (agy's hooks) may end with fewer items than it showed.
    for (const item of state.open.values())
      if (TurnItem.guards.ToolCall(item))
        hooks.emit(
          ItemCompleted({
            turnId,
            item: TurnItem.cases.ToolCall.make({ ...item, status: "failed" }),
          })
        );
    state.open.clear();
  };

  /** A Turn's end leaves no tool row running: ACP says nothing more of them. */
  const closeToolCalls = (turnId: TurnId) => {
    for (const state of toolCalls.values()) {
      if (state.open.size === 0 || state.done) continue;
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
      open: previous?.open ?? new Map(),
      done: false,
    };

    toolCalls.set(fields.toolCallId, state);
    emitToolCall(turnId, state);
  };

  const turnUpdate = (turnId: TurnId, update: P.SessionUpdate) => {
    switch (update.sessionUpdate) {
      case "agent_message_chunk":
        return messageChunk(turnId, update.messageId ?? null, blockText(update.content));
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
