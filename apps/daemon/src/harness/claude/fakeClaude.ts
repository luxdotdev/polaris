/**
 * A scripted stand-in for the Agent SDK's `query()`, for tests. The test pushes
 * SDK messages with `emit`, reads what the driver sent with `nextInput`, and can
 * call the driver's `canUseTool` like the `claude` child would.
 */
import type {
  Options,
  PermissionResult,
  PermissionUpdate,
  Query,
  SDKMessage,
  SDKMessageOrigin,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { Effect, Fiber, Predicate, type Schema, Stream } from "effect";
import type { HarnessEvent } from "../HarnessDriver.ts";
import type { QueryFn } from "./ClaudeDriver.ts";
import { Inbox } from "./inbox.ts";

/** A test's stand-in for an SDK content block, stream event or structured result. */
type Json = Schema.Json;

/** The members of `Query` the driver calls. */
type FakeQuery = Pick<
  Query,
  | "next"
  | "return"
  | "throw"
  | typeof Symbol.asyncIterator
  | "interrupt"
  | "stopTask"
  | "backgroundTasks"
  | "setPermissionMode"
  | "setModel"
  | "applyFlagSettings"
  | "supportedModels"
  | "supportedCommands"
  | "close"
  | "usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET"
  | "getContextUsage"
>;

/** What the fake's permission callback is asked about. */
interface PermissionAsk {
  readonly toolUseID: string;
  readonly suggestions?: PermissionUpdate[];
  readonly signal?: AbortSignal;
}

/** Start a real child that outlives SDK EOF and query.close(); releasing its stdin lets it exit. */
export const holdClaudeProcess = (options: Options) => {
  const child = options.spawnClaudeCodeProcess!({
    command: process.execPath,
    args: ["-e", "process.stdin.resume()"],
    env: {},
    signal: new AbortController().signal,
  });

  const exited = Promise.withResolvers<void>();
  const onExit = () => exited.resolve();
  child.once("exit", onExit);

  return () => {
    child.stdin.end();

    return exited.promise;
  };
};

export class FakeClaude {
  options: Options | null = null;
  readonly inputs: SDKUserMessage[] = [];
  readonly permissionModes: string[] = [];
  /** `setModel` calls; undefined is "back to the default". */
  readonly models: Array<string | undefined> = [];
  readonly flagSettings: Array<Parameters<Query["applyFlagSettings"]>[0]> = [];
  /** Control requests this fake Claude Code refuses, as an older one would. */
  readonly refuses = new Set<
    "setModel" | "applyFlagSettings" | "setPermissionMode" | "supportedModels"
  >();
  /** What `supportedModels()` answers. */
  modelInfos: Awaited<ReturnType<Query["supportedModels"]>> = [];
  /** What `supportedCommands()` answers. */
  commands: Awaited<ReturnType<Query["supportedCommands"]>> = [];
  interrupts = 0;
  /** Task ids the driver asked to stop. */
  readonly stoppedTasks: Array<string> = [];
  /** `backgroundTasks` calls (undefined: every foreground task), and what the fake answers. */
  readonly backgrounded: Array<string | undefined> = [];
  backgroundReply: boolean | Error = true;
  /** `cancel_async_message` uuids, and what the fake answers (false: already dequeued). */
  readonly cancelledMessages: Array<string> = [];
  cancelReply: boolean | Error | Promise<boolean> = true;
  closed = false;
  /** How often the driver asked `get_usage`, and what the fake answers (a reply or a failure). */
  usageCalls = 0;
  usageReply: Json | Error = { rate_limits_available: false, rate_limits: null };
  /** How often the driver asked `getContextUsage`, and what the fake answers (null: it refuses). */
  contextCalls = 0;
  contextReply: {
    totalTokens: number;
    maxTokens: number;
    categories?: Array<{ name: string; tokens: number; kind: "used" | "free" | "buffer" }>;
    memoryFiles?: Array<{ path: string; type: string; tokens: number }>;
    mcpTools?: Array<{ name: string; serverName: string; tokens: number; isLoaded?: boolean }>;
    agents?: Array<{ agentType: string; source: string; tokens: number }>;
    skills?: {
      totalSkills: number;
      includedSkills: number;
      tokens: number;
      skillFrontmatter: Array<{ name: string; source: string; tokens: number }>;
    };
    autoCompactThreshold?: number;
  } | null = null;
  private readonly out = new Inbox<SDKMessage>();
  private inputWaiters: Array<() => void> = [];
  private emitted = 0;
  private read = 0;
  private processed = 0;
  private processedWaiters: Array<() => void> = [];
  private usageWaiters: Array<() => void> = [];
  private cancelWaiters: Array<() => void> = [];

  readonly query: QueryFn = ({ prompt, options }) => {
    this.options = options ?? null;

    if (!Predicate.isString(prompt)) void this.pump(prompt);
    const iterator = this.out[Symbol.asyncIterator]();

    const fake: FakeQuery = {
      next: async () => {
        this.processed = this.read;

        for (const resolve of this.processedWaiters.splice(0)) resolve();
        const frame = await iterator.next();

        if (frame.done !== true) this.read++;

        return frame;
      },
      return: () => iterator.return!(),
      throw: (cause) => Promise.reject(cause),
      [Symbol.asyncIterator]: () => query,
      interrupt: async () => {
        this.interrupts++;

        return undefined;
      },
      stopTask: async (taskId) => {
        this.stoppedTasks.push(taskId);
      },
      backgroundTasks: async (toolUseId) => {
        this.backgrounded.push(toolUseId);

        if (this.backgroundReply instanceof Error) throw this.backgroundReply;

        return this.backgroundReply;
      },
      setPermissionMode: async (mode) => {
        if (this.refuses.has("setPermissionMode")) throw new Error("Auto mode is unavailable");
        this.permissionModes.push(mode);
      },
      setModel: async (model) => {
        if (this.refuses.has("setModel")) throw new Error("Unsupported control request: set_model");
        this.models.push(model);
      },
      applyFlagSettings: async (settings) => {
        if (this.refuses.has("applyFlagSettings"))
          throw new Error("Unsupported control request: apply_flag_settings");
        this.flagSettings.push(settings);
      },
      supportedModels: async () => {
        if (this.refuses.has("supportedModels")) throw new Error("Model metadata unavailable");

        return this.modelInfos;
      },
      supportedCommands: async () => this.commands,
      close: () => {
        this.closed = true;
        this.out.end();
      },
      usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () => {
        this.usageCalls++;

        for (const resolve of this.usageWaiters.splice(0)) resolve();

        if (this.usageReply instanceof Error) throw this.usageReply;

        // SAFETY: the driver decodes the reply with its own schema before reading it.
        return this.usageReply as Awaited<
          ReturnType<Query["usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET"]>
        >;
      },
      getContextUsage: async () => {
        this.contextCalls++;

        if (this.contextReply === null) throw new Error("Unsupported control request");

        const reply = {
          categories: [],
          memoryFiles: [],
          mcpTools: [],
          agents: [],
          isAutoCompactEnabled: true,
          ...this.contextReply,
        };

        // SAFETY: the driver reads only the fields above and the optional ones `contextReply` may set.
        return reply as Awaited<ReturnType<Query["getContextUsage"]>>;
      },
    };

    /** `cancel_async_message`: on the SDK's `Query`, though its types leave it out. */
    const cancelAsyncMessage = async (uuid: string) => {
      this.cancelledMessages.push(uuid);

      for (const resolve of this.cancelWaiters.splice(0)) resolve();

      if (this.cancelReply instanceof Error) throw this.cancelReply;

      return this.cancelReply;
    };

    // SAFETY: the driver calls only the members of `Query` that `FakeQuery` picks.
    const query = Object.assign(fake as Query, { cancelAsyncMessage });

    return query;
  };

  private async pump(prompt: AsyncIterable<SDKUserMessage>) {
    for await (const message of prompt) {
      this.inputs.push(message);

      for (const w of this.inputWaiters.splice(0)) w();
    }
  }

  /** Resolves with the n-th (0-based) user message the driver sent. */
  async nextInput(n: number): Promise<SDKUserMessage> {
    const waitInput = (resolve: () => void) => void this.inputWaiters.push(resolve);

    while (this.inputs.length <= n) await new Promise<void>(waitInput);

    return this.inputs[n]!;
  }

  /** The driver asked for the next frame after processing every frame emitted so far. */
  async waitProcessed(): Promise<void> {
    const target = this.emitted;
    const waitFrame = (resolve: () => void) => void this.processedWaiters.push(resolve);

    while (this.processed < target) await new Promise<void>(waitFrame);
  }

  /** Resolves once `get_usage` has been called at least `count` times. */
  async waitUsage(count = 1): Promise<void> {
    const waitCall = (resolve: () => void) => void this.usageWaiters.push(resolve);

    while (this.usageCalls < count) await new Promise<void>(waitCall);
  }

  /** Resolves once `cancel_async_message` has been called at least `count` times. */
  async waitCancel(count = 1): Promise<void> {
    const waitCall = (resolve: () => void) => void this.cancelWaiters.push(resolve);

    while (this.cancelledMessages.length < count) await new Promise<void>(waitCall);
  }

  emit(message: FakeMessage | SDKMessage): void {
    this.emitted++;
    // SAFETY: the driver reads only the fields the builders below set on each message.
    this.out.push(message as SDKMessage);
  }

  /** Claude stops answering: runs the driver's Stop hooks, as the `claude` child would. */
  async stop(transcriptPath: string): Promise<void> {
    const input = {
      hook_event_name: "Stop" as const,
      session_id: "claude-session-1",
      transcript_path: transcriptPath,
      cwd: this.options?.cwd ?? "",
      stop_hook_active: false,
    };

    for (const matcher of this.options?.hooks?.Stop ?? [])
      for (const hook of matcher.hooks)
        await hook(input, undefined, { signal: new AbortController().signal });
  }

  /** End the SDK stream without a final result; a real child may still be alive. */
  exit(): void {
    this.out.end();
  }

  askPermission(
    toolName: string,
    input: Record<string, Json>,
    extra: PermissionAsk
  ): Promise<PermissionResult | null> {
    const canUseTool = this.options?.canUseTool;

    if (!canUseTool) throw new Error("canUseTool was not provided");

    const context: Parameters<typeof canUseTool>[2] = {
      signal: extra.signal ?? new AbortController().signal,
      toolUseID: extra.toolUseID,
      requestId: `req-${extra.toolUseID}`,
    };

    if (extra.suggestions) context.suggestions = extra.suggestions;

    return canUseTool(toolName, input, context);
  }
}

// Builders for the SDK messages the tests script.
export const init = (sessionId: string, permissionMode?: Options["permissionMode"]) => ({
  type: "system" as const,
  subtype: "init" as const,
  session_id: sessionId,
  permissionMode,
  uuid: crypto.randomUUID(),
});

export const status = (permissionMode: NonNullable<Options["permissionMode"]>) => ({
  type: "system" as const,
  subtype: "status" as const,
  session_id: "cursor",
  status: null,
  permissionMode,
  uuid: crypto.randomUUID(),
});

/** A top-level frame's parent; `inSubagent` sets a Subagent's. */
const NO_PARENT: string | null = null;

export const assistant = (id: string, content: ReadonlyArray<Json>, usage?: Json) => ({
  type: "assistant" as const,
  message: { id, role: "assistant" as const, content, usage },
  parent_tool_use_id: NO_PARENT,
  uuid: crypto.randomUUID(),
  session_id: "s",
});

interface ToolResultOptions {
  readonly isError?: boolean;
  readonly structured?: Json;
}

interface FakeToolResultBlock {
  type: "tool_result";
  tool_use_id: string;
  content: string;
  is_error?: true;
}

export const toolResult = (toolUseId: string, content: string, options: ToolResultOptions = {}) => {
  const block: FakeToolResultBlock = {
    type: "tool_result",
    tool_use_id: toolUseId,
    content,
  };

  if (options.isError) block.is_error = true;

  return {
    type: "user" as const,
    message: { role: "user" as const, content: [block] },
    parent_tool_use_id: NO_PARENT,
    tool_use_result: options.structured,
    session_id: "s",
  };
};

export const streamEvent = (event: Json) => ({
  type: "stream_event" as const,
  event,
  parent_tool_use_id: null,
  uuid: crypto.randomUUID(),
  session_id: "s",
});

interface ResultOptions {
  readonly subtype?: string;
  /** Each Model's usage, as `modelUsage` reports it (its context window). */
  readonly modelUsage?: Json;
  readonly isError?: boolean;
  readonly text?: string;
  readonly errors?: string[];
}

interface FakeResult {
  type: "result";
  subtype: string;
  is_error: boolean;
  result: string;
  errors: string[];
  session_id: string;
  uuid: string;
  user_message_uuids?: string[];
  user_message_uuid?: string | undefined;
  modelUsage?: Json;
  origin?: SDKMessageOrigin;
}

export const result = (uuids: string[] | null, options: ResultOptions = {}) => {
  const message: FakeResult = {
    type: "result",
    subtype: options.subtype ?? "success",
    is_error: options.isError ?? false,
    result: options.text ?? "",
    errors: options.errors ?? [],
    session_id: "s",
    uuid: crypto.randomUUID(),
  };

  if (options.modelUsage !== undefined) message.modelUsage = options.modelUsage;

  if (uuids) {
    message.user_message_uuids = uuids;
    message.user_message_uuid = uuids.at(-1);
  }

  return message;
};

export const rateLimitEvent = (info: Json) => ({
  type: "rate_limit_event" as const,
  rate_limit_info: info,
  uuid: crypto.randomUUID(),
  session_id: "s",
});

/** A Subagent starts, spawned by the Agent call `toolUseId`. */
export const taskStarted = (
  toolUseId: string,
  description: string,
  options: { readonly background?: boolean; readonly subagentType?: string } = {}
) => ({
  type: "system" as const,
  subtype: "task_started" as const,
  task_id: `task-${toolUseId}`,
  tool_use_id: toolUseId,
  description,
  subagent_type: options.subagentType,
  is_backgrounded: options.background ?? false,
  task_type: "local_agent",
  uuid: crypto.randomUUID(),
  session_id: "s",
});

export const compactBoundary = (preTokens: number, postTokens: number) => ({
  type: "system" as const,
  subtype: "compact_boundary" as const,
  compact_metadata: { trigger: "auto" as const, pre_tokens: preTokens, post_tokens: postTokens },
  uuid: crypto.randomUUID(),
  session_id: "s",
});

export const taskNotification = (
  toolUseId: string,
  status: "completed" | "failed" | "stopped"
) => ({
  type: "system" as const,
  subtype: "task_notification" as const,
  task_id: `task-${toolUseId}`,
  tool_use_id: toolUseId,
  status,
  output_file: "",
  summary: "",
  uuid: crypto.randomUUID(),
  session_id: "s",
});

/** The same frame, as the Subagent spawned by `parentToolUseId` sends it. */
export const inSubagent = <M extends ReturnType<typeof assistant> | ReturnType<typeof toolResult>>(
  parentToolUseId: string,
  message: M
): M => ({ ...message, parent_tool_use_id: parentToolUseId });

/** Collects a session's events through one tracked fiber, waking waiters on each event or end. */
export const collectEvents = (
  stream: Stream.Stream<HarnessEvent>,
  options: { readonly map?: (event: HarnessEvent) => HarnessEvent } = {}
) => {
  const events: Array<HarnessEvent> = [];
  const raw: Array<HarnessEvent> = [];
  let ended = false;
  const waiters = new Set<() => void>();

  const wake = () => {
    for (const notify of Array.from(waiters)) notify();
  };

  const fiber = Effect.runFork(
    Stream.runForEach(stream, (event) =>
      Effect.sync(() => {
        raw.push(event);
        events.push(options.map === undefined ? event : options.map(event));
        wake();
      })
    ).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          ended = true;
          wake();
        })
      )
    )
  );

  const waitFor = (predicate: () => boolean, label = "condition", timeoutMs = 15_000) => {
    if (predicate()) return Promise.resolve();

    const awaitMatch = (resolve: () => void, reject: (error: Error) => void) => {
      const done = () => {
        if (!predicate()) return;
        clearTimeout(timer);
        waiters.delete(done);
        resolve();
      };

      const onTimeout = () => {
        waiters.delete(done);
        reject(new Error(`timed out waiting for ${label}; events: ${JSON.stringify(events)}`));
      };

      const timer = setTimeout(onTimeout, timeoutMs);

      waiters.add(done);
    };

    return new Promise<void>(awaitMatch);
  };

  /** Yields Effect fiber turns so any event already queued by the driver reaches `events`. */
  const drain = async () => {
    await Effect.runPromise(Effect.yieldNow.pipe(Effect.andThen(Effect.yieldNow)));
  };

  const dropResult = () => undefined;

  return {
    events,
    raw,
    isEnded: () => ended,
    waitFor,
    drain,
    join: () => Effect.runPromise(Fiber.await(fiber)).then(dropResult),
  };
};

/** A message the fake Claude sends: one of the builders' shapes. */
export type FakeMessage =
  | ReturnType<typeof rateLimitEvent>
  | ReturnType<typeof init>
  | ReturnType<typeof status>
  | ReturnType<typeof assistant>
  | ReturnType<typeof toolResult>
  | ReturnType<typeof streamEvent>
  | ReturnType<typeof result>
  | ReturnType<typeof taskStarted>
  | ReturnType<typeof taskNotification>
  | ReturnType<typeof compactBoundary>;
