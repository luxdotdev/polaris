/**
 * What `cursor-agent acp` 2026.12.01-2cce722 sent, captured on macOS: `initialize`, `session/new`
 * (Model list cut to three) and its permission requests. Long tool call ids are shortened.
 */

export const CURSOR_INITIALIZE = {
  protocolVersion: 1,
  agentCapabilities: {
    loadSession: true,
    mcpCapabilities: { http: true, sse: true },
    promptCapabilities: { audio: false, embeddedContext: false, image: true },
    sessionCapabilities: { list: {} },
  },
  authMethods: [
    {
      id: "cursor_login",
      name: "Cursor Login",
      description:
        "Authenticate using existing Cursor login credentials. Run 'agent login' first if not logged in.",
    },
  ],
};

const MODES = [
  { id: "agent", name: "Agent", description: "Full agent capabilities with tool access" },
  {
    id: "plan",
    name: "Plan",
    description: "Read-only mode for planning and designing before implementation",
  },
  { id: "ask", name: "Ask", description: "Q&A mode - no edits or command execution" },
];

export const CURSOR_SESSION = {
  modes: { currentModeId: "agent", availableModes: MODES },
  configOptions: [
    {
      id: "mode",
      name: "Mode",
      description: "Controls how the agent executes tasks",
      category: "mode",
      type: "select",
      currentValue: "agent",
      options: MODES.map(({ id, name, description }) => ({ value: id, name, description })),
    },
    {
      id: "model",
      name: "Model",
      description: "Controls which model variant is used for responses",
      category: "model",
      type: "select",
      currentValue: "claude-sonnet-4-6[thinking=true,context=200k,effort=medium]",
      options: [
        { value: "auto-smart[optimize_for=balanced]", name: "Auto Balance" },
        { value: "composer-2.5[fast=true]", name: "composer-2.5" },
        {
          value: "claude-sonnet-4-6[thinking=true,context=200k,effort=medium]",
          name: "claude-sonnet-4-6",
        },
      ],
    },
  ],
};

export const CURSOR_PERMISSION_OPTIONS = [
  { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
  { optionId: "allow-always", name: "Allow always", kind: "allow_always" },
  { optionId: "reject-once", name: "Reject", kind: "reject_once" },
] as const;

/** A call on an MCP server's tool: the request carries no raw input, only this title. */
export const cursorMcpPermission = (server: string, tool: string) => ({
  toolCallId: `call-${server}-${tool}`,
  title: `${server}-${tool}: ${tool}`,
  kind: "other" as const,
  status: "pending" as const,
  content: [
    {
      type: "content" as const,
      content: { type: "text" as const, text: '```json\n{\n  "title": "hi"\n}\n```' },
    },
  ],
});

/** The `tool_call_update` before it, which does carry the server and tool. */
export const cursorMcpUpdate = (server: string, tool: string) => ({
  toolCallId: `call-${server}-${tool}`,
  title: `${server}: ${tool}`,
  rawInput: { providerIdentifier: server, toolName: tool, args: { title: "hi" } },
});

// Synthesized from cursor-agent 2026.12.01's ACP tool card and extension sender.
type Todo = { readonly id: string; readonly content: string; readonly status: string };

export const cursorTodoCall = (
  toolCallId: string,
  todos: ReadonlyArray<Todo>,
  sessionId?: string
) => ({
  sessionId,
  update: {
    sessionUpdate: "tool_call",
    toolCallId,
    title: `Update TODOs: ${todos.map((todo) => todo.content).join(", ")}`,
    kind: "other",
    status: "pending",
    rawInput: { _toolName: "updateTodos", todos },
  },
});

export const cursorTodoSteps = (
  toolCallId: string,
  todos: ReadonlyArray<Todo>,
  merge: boolean,
  sessionId?: string
) => [
  cursorTodoCall(toolCallId, todos, sessionId),
  { sessionId, update: { sessionUpdate: "tool_call_update", toolCallId, status: "completed" } },
  cursorTodosRequest(toolCallId, todos, merge),
];

export const cursorTodosRequest = (
  toolCallId: string,
  todos: ReadonlyArray<unknown>,
  merge: boolean
) => ({
  request: { method: "cursor/update_todos", params: { toolCallId, todos, merge } },
});

export const CURSOR_SHELL_PERMISSION = {
  toolCallId: "call-shell",
  title: "`echo hi`",
  kind: "execute" as const,
  status: "pending" as const,
  content: [
    {
      type: "content" as const,
      content: { type: "text" as const, text: "Not in allowlist: echo" },
    },
  ],
};
